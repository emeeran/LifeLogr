//! Live end-to-end sync: the real phone core against a REAL desktop backend
//! over HTTP — no mock transport. `sync_roundtrip.rs` pins the protocol
//! against a fake desktop; this one proves the two actual programs agree.
//!
//! Ignored by default (it needs a running backend). Run it against an
//! ISOLATED backend — never the real app — with the LAN listener enabled:
//!
//! ```sh
//! # backend/: throwaway data dir + config + key, listener on a spare port
//! LIFELOGR_DATA_DIR=$D DATABASE_URL=sqlite+aiosqlite:///$D/lifelogr.db \
//!   XDG_CONFIG_HOME=$D/xdg SECRET_KEY=$(openssl rand -hex 32) \
//!   SYNC_LISTENER_PORT=18866 uv run uvicorn app.main:app --port 8791
//! # mobile/:
//! LIFELOGR_E2E_API=http://127.0.0.1:8791 cargo test --test live_desktop_e2e -- --ignored
//! ```
//!
//! The test enables the listener itself (`PUT /settings/device-sync`) and
//! pairs through the LAN address it reports — pairing from loopback opens a
//! fresh window by design, so the phone must come in over the LAN side.

use std::time::{Duration, Instant};

use lifelogr_mobile_core::commands::dispatch;
use lifelogr_mobile_core::sync::transport::{BinaryReply, SyncTransport};
use lifelogr_mobile_core::sync::{self};
use lifelogr_mobile_core::Store;
use serde_json::{json, Value};

struct Http(reqwest::blocking::Client);

impl Http {
    fn new() -> Self {
        Self(
            reqwest::blocking::Client::builder()
                .timeout(Duration::from_secs(60))
                .build()
                .expect("client"),
        )
    }
}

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

/// The desktop's own (loopback) API — what its UI calls.
struct Desktop {
    http: reqwest::blocking::Client,
    base: String,
}

impl Desktop {
    fn call(&self, method: &str, path: &str, body: Option<Value>) -> Value {
        let url = format!("{}/api/v1{path}", self.base);
        let req = match method {
            "GET" => self.http.get(&url),
            "POST" => self.http.post(&url),
            "PUT" => self.http.put(&url),
            "PATCH" => self.http.patch(&url),
            "DELETE" => self.http.delete(&url),
            m => panic!("method {m}"),
        };
        let req = match body {
            Some(b) => req.json(&b),
            None => req,
        };
        let resp = req
            .send()
            .unwrap_or_else(|e| panic!("{method} {path}: {e}"));
        let status = resp.status();
        let text = resp.text().unwrap_or_default();
        assert!(status.is_success(), "{method} {path} → {status}: {text}");
        serde_json::from_str(&text).unwrap_or(Value::Null)
    }

    fn entry_titled(&self, title: &str) -> Option<Value> {
        let q = urlencode(title);
        let found = self.call("GET", &format!("/entries/search?q={q}"), None);
        found["items"]
            .as_array()?
            .iter()
            .find(|e| e["title"] == title)
            .cloned()
    }
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn phone(store: &Store, command: &str, args: Value) -> Value {
    dispatch(store, command, &args).unwrap_or_else(|e| panic!("{command}: {e:?}"))
}

fn phone_sync(store: &Store, t: &Http, command: &str, args: Value) -> Value {
    sync::dispatch(store, t, None, command, &args).unwrap_or_else(|e| panic!("{command}: {e:?}"))
}

fn phone_entry_titled(store: &Store, title: &str) -> Option<Value> {
    let list = phone(
        store,
        "entries_list",
        json!({ "offset": 0, "limit": 100, "tagIds": null, "year": null, "month": null, "templateId": null }),
    );
    list["items"]
        .as_array()?
        .iter()
        .find(|e| e["title"] == title)
        .cloned()
}

#[test]
#[ignore = "needs a running isolated desktop backend (LIFELOGR_E2E_API)"]
fn phone_and_desktop_sync_both_ways_over_http() {
    let base = std::env::var("LIFELOGR_E2E_API").expect("set LIFELOGR_E2E_API");
    let desk = Desktop {
        http: reqwest::blocking::Client::new(),
        base,
    };
    let t = Http::new();
    let tag = format!(
        "{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis()
    );

    // ── Desktop: listener on, wait for it to report running. ──
    desk.call(
        "PUT",
        "/settings/device-sync",
        Some(json!({ "enabled": true })),
    );
    let deadline = Instant::now() + Duration::from_secs(10);
    let listener = loop {
        let st = desk.call("GET", "/settings/device-sync", None);
        if st["listener_running"] == true {
            break st;
        }
        assert!(Instant::now() < deadline, "listener never came up: {st}");
        std::thread::sleep(Duration::from_millis(200));
    };
    let lan = desk.call(
        "PUT",
        "/settings/device-sync",
        Some(json!({ "enabled": true })),
    );
    let host = lan["host"].as_str().expect("LAN host").to_string();
    let port = lan["port"].as_i64().expect("LAN port");
    assert_eq!(listener["enabled"], true);

    // ── Both sides write before pairing. ──
    let d_title = format!("desk-{tag}");
    let d_entry = desk.call(
        "POST",
        "/entries",
        Some(json!({ "entry_date": "2026-12-10", "title": d_title, "body": "written on desktop" })),
    );
    let d_note_title = format!("desk-note-{tag}");
    desk.call(
        "POST",
        "/notes",
        Some(json!({ "title": d_note_title, "body": "desktop note #e2e" })),
    );

    let store = Store::open_in_memory().expect("phone store");
    let p_title = format!("phone-{tag}");
    let p_entry = phone(
        &store,
        "entries_create",
        json!({ "payload": { "entry_date": "2026-12-11", "title": p_title, "body": "written on phone" } }),
    );
    // Edited again before it ever syncs (offline create + edit).
    phone(
        &store,
        "entries_update",
        json!({ "id": p_entry["id"], "payload": { "body": "written on phone, edited offline" } }),
    );
    let p_note_title = format!("phone-note-{tag}");
    phone(
        &store,
        "notes_create",
        json!({ "payload": { "title": p_note_title, "body": "phone note" } }),
    );

    // ── Pair: desktop UI opens the window (gets the code), phone confirms
    //    over the LAN listener with that code. A wrong code is refused. ──
    let init = desk.call(
        "POST",
        "/sync/pair/init",
        Some(json!({ "device_name": "desktop-ui" })),
    );
    let code = init["code"]
        .as_str()
        .expect("loopback gets the code")
        .to_string();
    let wrong = if code == "000000" { "111111" } else { "000000" };
    let err = sync::dispatch(
        &store,
        &t,
        None,
        "sync_pair",
        &json!({ "host": host, "port": port, "code": wrong, "deviceName": "e2e-phone" }),
    )
    .expect_err("wrong code must not pair");
    assert!(err.status >= 400, "wrong code surfaced: {err:?}");

    let init = desk.call(
        "POST",
        "/sync/pair/init",
        Some(json!({ "device_name": "desktop-ui" })),
    );
    let code = init["code"].as_str().unwrap().to_string();
    let paired = phone_sync(
        &store,
        &t,
        "sync_pair",
        json!({ "host": host, "port": port, "code": code, "deviceName": "e2e-phone" }),
    );
    let device_id = paired["device_id"].as_i64().expect("device id");

    // ── First sync: bootstrap pull + outbox push. ──
    let r1 = phone_sync(&store, &t, "sync_run_now", json!({}));
    assert!(
        r1["pulled"].as_i64().unwrap_or(0) >= 2,
        "pulled desktop rows: {r1}"
    );

    // Desktop → phone.
    let got = phone_entry_titled(&store, &d_title).expect("desktop entry reached the phone");
    assert_eq!(got["entry_date"], "2026-12-10");
    let notes = phone(&store, "notes_list", json!({ "offset": 0, "limit": 100 }));
    assert!(
        notes.to_string().contains(&d_note_title),
        "desktop note reached the phone"
    );

    // Phone → desktop.
    let on_desk = desk
        .entry_titled(&p_title)
        .expect("phone entry reached the desktop");
    assert_eq!(on_desk["entry_date"], "2026-12-11");
    let on_desk_full = desk.call("GET", &format!("/entries/{}", on_desk["id"]), None);
    assert_eq!(
        on_desk_full["body"], "written on phone, edited offline",
        "the offline edit applied on top of the create, no conflict"
    );
    let desk_notes = desk.call("GET", "/notes?limit=100", None);
    assert!(
        desk_notes.to_string().contains(&p_note_title),
        "phone note reached the desktop"
    );

    // ── Edits flow both ways: phone retitles + moves its entry (meta group),
    //    desktop rewrites its entry body (content group). ──
    let p_id = p_entry["id"].as_i64().unwrap();
    let p_title2 = format!("phone-moved-{tag}");
    phone(
        &store,
        "entries_update",
        json!({ "id": p_id, "payload": { "title": p_title2, "entry_date": "2026-12-12" } }),
    );
    let d_id = d_entry["id"].as_i64().unwrap();
    desk.call(
        "PATCH",
        &format!("/entries/{d_id}"),
        Some(json!({ "body": "edited on desktop" })),
    );

    let r2 = phone_sync(&store, &t, "sync_run_now", json!({}));
    let moved = desk
        .entry_titled(&p_title2)
        .unwrap_or_else(|| panic!("phone retitle reached the desktop: {r2}"));
    assert_eq!(moved["entry_date"], "2026-12-12", "phone date move synced");
    let local_id = phone_entry_titled(&store, &d_title).unwrap()["id"].clone();
    let full = phone(&store, "entries_get", json!({ "id": local_id }));
    assert_eq!(
        full["body"], "edited on desktop",
        "desktop edit reached the phone"
    );

    // ── Phone delete → desktop trash. ──
    phone(&store, "entries_delete", json!({ "id": p_id }));
    phone_sync(&store, &t, "sync_run_now", json!({}));
    assert!(
        desk.entry_titled(&p_title2).is_none(),
        "phone delete removed the entry from the desktop's live list"
    );

    // ── Clean status, then revoke: the phone is locked out. ──
    let st = phone_sync(&store, &t, "sync_status", json!({}));
    assert_eq!(st["pending_outbox"], 0, "outbox drained: {st}");
    assert_eq!(
        phone_sync(&store, &t, "sync_conflicts", json!({}))
            .as_array()
            .map(Vec::len),
        Some(0),
        "no conflicts"
    );
    desk.call(
        "POST",
        &format!("/sync/devices/{device_id}/revoke"),
        Some(json!({})),
    );
    let locked = sync::dispatch(&store, &t, None, "sync_run_now", &json!({}));
    assert!(locked.is_err(), "a revoked phone can no longer sync");
}
