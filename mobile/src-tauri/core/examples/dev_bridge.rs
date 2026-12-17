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
//! built into the shell). Loopback alone does not authenticate a browser
//! page, so every call must carry the per-run token the bridge prints at
//! start (`X-Bridge-Token`) AND the one dev `Origin` given on the command
//! line (a missing Origin is refused too); CORS admits only that origin,
//! and request bodies are capped.
//!
//! ```sh
//! cargo run --example dev_bridge -- /tmp/phone.db 8899 http://127.0.0.1:5173
//! ```
//! Page shim (Playwright `addInitScript`, before the app loads; TOKEN is
//! the value the bridge printed):
//! ```js
//! window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
//!   const r = await fetch('http://127.0.0.1:8899/invoke', { method: 'POST',
//!     headers: { 'Content-Type': 'application/json', 'X-Bridge-Token': TOKEN },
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

/// Largest request body accepted (phone captures travel as base64 JSON).
const MAX_BODY: usize = 64 * 1024 * 1024;
/// Longest request or header line, and the most header lines, accepted.
const MAX_LINE: u64 = 8 * 1024;
const MAX_HEADERS: usize = 100;

struct Bridge<'a> {
    store: &'a Store,
    transport: &'a Http,
    media_dir: &'a std::path::Path,
    origin: String,
    token: String,
}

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
    let usage = "usage: dev_bridge <db-path> [port] [allowed-origin]";
    let db = PathBuf::from(argv.next().expect(usage));
    let port: u16 = argv.next().map_or(8899, |p| p.parse().expect("port"));
    let origin = argv
        .next()
        .unwrap_or_else(|| "http://127.0.0.1:5173".to_string());
    let media_dir = db.with_extension("media");
    std::fs::create_dir_all(&media_dir).expect("media dir");
    let store = Store::open(&db).expect("phone store opens");
    let transport = Http(
        reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(120))
            .build()
            .expect("client"),
    );
    let mut raw = [0u8; 16];
    getrandom::getrandom(&mut raw).expect("random token");
    let bridge = Bridge {
        store: &store,
        transport: &transport,
        media_dir: &media_dir,
        origin,
        token: hex::encode(raw),
    };
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("bind");
    eprintln!(
        "dev_bridge: {} on http://127.0.0.1:{port} for {}",
        db.display(),
        bridge.origin
    );
    eprintln!("dev_bridge: token {}", bridge.token);
    for stream in listener.incoming().flatten() {
        if let Err(e) = serve(stream, &bridge) {
            eprintln!("dev_bridge: {e}");
        }
    }
}

fn read_line_capped(reader: &mut BufReader<TcpStream>) -> std::io::Result<String> {
    let mut line = String::new();
    reader.by_ref().take(MAX_LINE).read_line(&mut line)?;
    if !line.ends_with('\n') {
        return Err(std::io::Error::other("request line too long"));
    }
    Ok(line)
}

fn serve(mut stream: TcpStream, bridge: &Bridge) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let request_line = read_line_capped(&mut reader)?;
    let mut len = 0usize;
    let mut origin: Option<String> = None;
    let mut token: Option<String> = None;
    let mut done = false;
    for _ in 0..MAX_HEADERS {
        let line = read_line_capped(&mut reader)?;
        if line.trim().is_empty() {
            done = true;
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            let v = v.trim().to_string();
            if k.eq_ignore_ascii_case("content-length") {
                len = v.parse().unwrap_or(0);
            } else if k.eq_ignore_ascii_case("origin") {
                origin = Some(v);
            } else if k.eq_ignore_ascii_case("x-bridge-token") {
                token = Some(v);
            }
        }
    }
    if !done {
        return reply(
            &mut stream,
            &bridge.origin,
            431,
            r#"{"detail":"too many headers"}"#,
        );
    }
    if request_line.starts_with("OPTIONS") {
        return reply(&mut stream, &bridge.origin, 204, "");
    }
    // Every call comes from the dev page's fetch, which always sends Origin:
    // a missing one is not the page, so it is refused like a wrong one.
    if origin.as_deref() != Some(bridge.origin.as_str()) {
        return reply(
            &mut stream,
            &bridge.origin,
            403,
            r#"{"detail":"origin not allowed"}"#,
        );
    }
    if token.as_deref() != Some(bridge.token.as_str()) {
        return reply(
            &mut stream,
            &bridge.origin,
            401,
            r#"{"detail":"bad bridge token"}"#,
        );
    }
    if len > MAX_BODY {
        return reply(
            &mut stream,
            &bridge.origin,
            413,
            r#"{"detail":"body too large"}"#,
        );
    }
    let mut body = vec![0; len];
    reader.read_exact(&mut body)?;
    let req: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let cmd = req["cmd"].as_str().unwrap_or_default();
    let args = req.get("args").cloned().unwrap_or(json!({}));
    let result = if sync::COMMANDS.contains(&cmd) {
        sync::dispatch(
            bridge.store,
            bridge.transport,
            Some(bridge.media_dir),
            cmd,
            &args,
        )
    } else {
        commands::dispatch(bridge.store, cmd, &args)
    };
    match result {
        Ok(v) => reply(&mut stream, &bridge.origin, 200, &v.to_string()),
        Err(e) => {
            eprintln!("dev_bridge: {cmd} → {} {}", e.status, e.detail);
            let status = u16::try_from(e.status).unwrap_or(500);
            reply(&mut stream, &bridge.origin, status, &json!(e).to_string())
        }
    }
}

fn reply(stream: &mut TcpStream, origin: &str, status: u16, body: &str) -> std::io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\n\
         Access-Control-Allow-Origin: {origin}\r\nVary: Origin\r\n\
         Access-Control-Allow-Headers: content-type, x-bridge-token\r\n\
         Access-Control-Allow-Methods: POST, OPTIONS\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}
