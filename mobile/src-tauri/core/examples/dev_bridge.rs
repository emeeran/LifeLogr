//! Dev bridge: serve the REAL phone core over local HTTP so the mobile SPA
//! can run in a desktop browser against it — no emulator, no stub data.
//!
//! The Android shell forwards each Tauri command to `commands::dispatch` or
//! `sync::dispatch` with the SPA's own argument object; this does the same
//! over `POST /invoke {"cmd": "...", "args": {...}}`. A page-side shim sets
//! `window.__TAURI_INTERNALS__.invoke` to POST here (see the usage below).
//! Sync commands use a real HTTP transport, so pairing and sync reach a real
//! desktop backend too.
//!
//! Dev/test only — binds 127.0.0.1, never ships in the APK (examples are not
//! built into the shell).
//!
//! ```sh
//! cargo run --example dev_bridge -- /tmp/phone.db 8899
//! ```
//! Page shim (Playwright `addInitScript`, before the app loads):
//! ```js
//! window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
//!   const r = await fetch('http://127.0.0.1:8899/invoke', { method: 'POST',
//!     body: JSON.stringify({ cmd, args: args ?? {} }) })
//!   const body = await r.json(); if (!r.ok) throw body; return body } }
//! ```

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::time::Duration;

use lifelogr_mobile_core::sync::transport::{BinaryReply, SyncTransport};
use lifelogr_mobile_core::{commands, sync, Store};
use serde_json::{json, Value};

struct Http(reqwest::blocking::Client);

impl SyncTransport for Http {
    fn post_json(
        &self,
        url: &str,
        headers: &[(String, String)],
        body: &Value,
    ) -> Result<(u16, Value), String> {
        let mut req = self.0.post(url).json(body);
        for (k, v) in headers {
            req = req.header(k, v);
        }
        let resp = req.send().map_err(|e| e.to_string())?;
        let status = resp.status().as_u16();
        let text = resp.text().map_err(|e| e.to_string())?;
        Ok((
            status,
            serde_json::from_str(&text).unwrap_or_else(|_| json!({ "detail": text })),
        ))
    }

    fn get_binary(&self, url: &str, headers: &[(String, String)]) -> Result<BinaryReply, String> {
        let mut req = self.0.get(url);
        for (k, v) in headers {
            req = req.header(k, v);
        }
        let resp = req.send().map_err(|e| e.to_string())?;
        let status = resp.status().as_u16();
        let hdrs = resp
            .headers()
            .iter()
            .filter_map(|(k, v)| v.to_str().ok().map(|v| (k.to_string(), v.to_string())))
            .collect();
        let ctype = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        Ok((
            status,
            ctype,
            hdrs,
            resp.bytes().map_err(|e| e.to_string())?.to_vec(),
        ))
    }
}

fn main() {
    let mut argv = std::env::args().skip(1);
    let db = PathBuf::from(argv.next().expect("usage: dev_bridge <db-path> [port]"));
    let port: u16 = argv.next().map_or(8899, |p| p.parse().expect("port"));
    let media_dir = db.with_extension("media");
    std::fs::create_dir_all(&media_dir).expect("media dir");
    let store = Store::open(&db).expect("phone store opens");
    let transport = Http(
        reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(120))
            .build()
            .expect("client"),
    );
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("bind");
    eprintln!("dev_bridge: {} on http://127.0.0.1:{port}", db.display());
    for stream in listener.incoming().flatten() {
        if let Err(e) = serve(stream, &store, &transport, &media_dir) {
            eprintln!("dev_bridge: {e}");
        }
    }
}

fn serve(
    mut stream: TcpStream,
    store: &Store,
    transport: &Http,
    media_dir: &std::path::Path,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut request_line = String::new();
    reader.read_line(&mut request_line)?;
    let mut len = 0usize;
    loop {
        let mut line = String::new();
        reader.read_line(&mut line)?;
        if line.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                len = v.trim().parse().unwrap_or(0);
            }
        }
    }
    if request_line.starts_with("OPTIONS") {
        return reply(&mut stream, 204, "");
    }
    let mut body = vec![0; len];
    reader.read_exact(&mut body)?;
    let req: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let cmd = req["cmd"].as_str().unwrap_or_default();
    let args = req.get("args").cloned().unwrap_or(json!({}));
    let result = if sync::COMMANDS.contains(&cmd) {
        sync::dispatch(store, transport, Some(media_dir), cmd, &args)
    } else {
        commands::dispatch(store, cmd, &args)
    };
    match result {
        Ok(v) => reply(&mut stream, 200, &v.to_string()),
        Err(e) => {
            eprintln!("dev_bridge: {cmd} → {} {}", e.status, e.detail);
            let status = u16::try_from(e.status).unwrap_or(500);
            reply(&mut stream, status, &json!(e).to_string())
        }
    }
}

fn reply(stream: &mut TcpStream, status: u16, body: &str) -> std::io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\n\
         Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\n\
         Access-Control-Allow-Methods: POST, OPTIONS\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}
