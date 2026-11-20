//! Sync engine: HTTP client over the desktop LAN listener + the
//! pull/push/bootstrap loop against the on-device store.
//!
//! State lives in the `settings` table: sync_host, sync_port, sync_device_id,
//! sync_session, sync_session_key, sync_resp_counter, sync_cursor_<entity>.
//! Session state is deliberately volatile (a reopen is one request).

use std::time::Duration;

use serde_json::{json, Value};

use crate::error::CommandError;
use crate::state::AppState;
use crate::store::fts;
use crate::sync::codec;

/// Entities pulled, in FK-safe order (parents before children).
const PULL_ENTITIES: &[&str] = &[
    "templates",
    "tags",
    "entries",
    "entry_tags",
    "note_folders",
    "notes",
    "note_pages",
    "note_tags",
    "note_media",
    "media",
    "voice_recordings",
    "reminders",
];

const DATE_COLS: &[&str] = &[
    "created_at",
    "updated_at",
    "deleted_at",
    "encrypted_at",
    "last_fired_at",
    "external_updated_at",
];

pub struct Engine {
    pub host: String,
    pub port: u16,
    pub agent: ureq::Agent,
}

impl Engine {
    fn new(host: String, port: u16) -> Result<Self, CommandError> {
        // Global timeout is essential: a hung request would otherwise leave
        // the sync UI's `running` guard stuck forever (observed live).
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(30)))
            .timeout_connect(Some(Duration::from_secs(10)))
            .build()
            .new_agent();
        Ok(Self { host, port, agent })
    }

    fn base(&self) -> String {
        format!("http://{}:{}/api/v1/sync", self.host, self.port)
    }

    fn post(&self, path: &str, body: &Value) -> Result<Value, CommandError> {
        let url = format!("{}{}", self.base(), path);
        println!("[sync] POST {path}");
        let mut resp = self
            .agent
            .post(&url)
            .header("Content-Type", "application/json")
            .send_json(body.clone())
            .map_err(|e| CommandError::Store(format!("sync http: {e}")))?;
        resp.body_mut()
            .read_json::<Value>()
            .map_err(|e| CommandError::Store(format!("sync json: {e}")))
    }

    fn get_binary(&self, path: &str, session: &str, proof: &str) -> Result<Vec<u8>, CommandError> {
        let url = format!("{}{}", self.base(), path);
        println!("[sync] GET {path}");
        let mut resp = self
            .agent
            .get(&url)
            .header("X-Sync-Session", session)
            .header("X-Sync-Media-Proof", proof)
            .call()
            .map_err(|e| CommandError::Store(format!("media http: {e}")))?;
        let mut buf = Vec::new();
        let mut reader = resp.body_mut().as_reader();
        reader
            .read_to_end(&mut buf)
            .map_err(|e| CommandError::Store(format!("media read: {e}")))?;
        Ok(buf)
    }
}

use std::io::Read as _;

// ---------------------------------------------------------------------------
// Settings helpers
// ---------------------------------------------------------------------------

fn setting_get(state: &AppState, key: &str) -> Option<String> {
    let conn = state.db.lock().unwrap();
    conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0))
        .ok()
}

fn setting_set(state: &AppState, key: &str, value: &str) {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = ?2",
        [key, value],
    )
    .ok();
}

// ---------------------------------------------------------------------------
// Pair + session
// ---------------------------------------------------------------------------

/// Pair against the desktop: POST pair/init → compute P → confirm.
/// Returns (device_id, desktop_session opened immediately).
pub fn pair(state: &AppState, host: &str, port: u16, code: &str, device_name: &str) -> Result<i64, CommandError> {
    let engine = Engine::new(host.into(), port)?;
    let init = engine.post("/pair/init", &json!({ "device_name": device_name }))?;
    let pairing_id = init["pairing_id"].as_str().unwrap_or_default().to_string();
    let salt = init["salt"].as_str().unwrap_or_default().to_string();
    let secret = codec::derive_pairing_secret(code, &salt)?;
    let proof = codec::proof_of(&secret, &format!("{pairing_id}:{device_name}"));
    let confirmed = engine.post(
        "/pair/confirm",
        &json!({ "pairing_id": pairing_id, "code": code, "proof": proof }),
    )?;
    let device_id = confirmed["device_id"].as_i64().ok_or_else(|| {
        CommandError::Store("pair/confirm returned no device_id".into())
    })?;

    setting_set(state, "sync_host", host);
    setting_set(state, "sync_port", &port.to_string());
    setting_set(state, "sync_device_id", &device_id.to_string());
    setting_set(state, "sync_secret_hex", &codec::hex_encode(&secret));
    Ok(device_id)
}

/// Open a session, store key + id in settings. Returns session_id.
pub fn open_session(state: &AppState) -> Result<String, CommandError> {
    let host = setting_get(state, "sync_host").ok_or_else(|| CommandError::invalid("not paired"))?;
    let port: u16 = setting_get(state, "sync_port")
        .and_then(|p| p.parse().ok())
        .unwrap_or(18766);
    let device_id: i64 = setting_get(state, "sync_device_id")
        .and_then(|d| d.parse().ok())
        .ok_or_else(|| CommandError::invalid("not paired"))?;
    let secret_hex = setting_get(state, "sync_secret_hex")
        .ok_or_else(|| CommandError::invalid("not paired"))?;
    let secret = codec::hex_decode(&secret_hex)?;
    let mut key32 = [0u8; 32];
    key32.copy_from_slice(&secret);

    let engine = Engine::new(host, port)?;
    let client_nonce = codec::rand_bytes::<16>()?;
    let cn_b64 = codec::base64_encode(&client_nonce);
    let proof = codec::proof_of(&key32, &cn_b64);
    let opened = engine.post(
        "/session/open",
        &json!({ "device_id": device_id, "client_nonce": cn_b64, "proof": proof }),
    )?;
    let session_id = opened["session_id"]
        .as_str()
        .ok_or_else(|| CommandError::Store("session/open missing id".into()))?
        .to_string();
    let server_nonce = codec::base64_decode(
        opened["server_nonce"].as_str().unwrap_or_default(),
    )?;
    let session_key = codec::hkdf_session_key(&key32, &client_nonce, &server_nonce)?;

    setting_set(state, "sync_session", &session_id);
    setting_set(state, "sync_session_key", &codec::hex_encode(&session_key));
    setting_set(state, "sync_resp_counter", "0");
    Ok(session_id)
}

fn sealed_request(
    state: &AppState,
    engine: &Engine,
    path: &str,
    payload: Value,
) -> Result<Value, CommandError> {
    let session = setting_get(state, "sync_session")
        .ok_or_else(|| CommandError::invalid("no session"))?;
    let key_hex = setting_get(state, "sync_session_key")
        .ok_or_else(|| CommandError::invalid("no session"))?;
    let key = codec::hex_decode(&key_hex)?;
    let mut key32 = [0u8; 32];
    key32.copy_from_slice(&key);
    let device_id: i64 = setting_get(state, "sync_device_id")
        .and_then(|d| d.parse().ok())
        .unwrap_or(0);
    let counter: i64 = setting_get(state, "sync_counter")
        .and_then(|c| c.parse().ok())
        .unwrap_or(0)
        + 1;
    setting_set(state, "sync_counter", &counter.to_string());

    let env = codec::seal(&key32, &format!("{device_id}:{counter}"), &payload)?;
    let resp = engine.post(path, &env)?;

    let resp_counter: i64 = setting_get(state, "sync_resp_counter")
        .and_then(|c| c.parse().ok())
        .unwrap_or(0)
        + 1;
    setting_set(state, "sync_resp_counter", &resp_counter.to_string());
    codec::open(&key32, &format!("resp:{session}:{resp_counter}"), &resp)
}

// ---------------------------------------------------------------------------
// Pull + apply
// ---------------------------------------------------------------------------

fn table_columns(conn: &rusqlite::Connection, table: &str) -> Vec<String> {
    let Ok(mut stmt) = conn.prepare(&format!("PRAGMA table_info({table})")) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(1)) else {
        return Vec::new();
    };
    rows.filter_map(Result::ok).collect()
}

/// Apply one pulled row: insert by uuid or update when remote is newer (LWW).
fn apply_row(
    conn: &rusqlite::Connection,
    entity: &str,
    row: &Value,
) -> Result<&'static str, CommandError> {
    let uuid = row
        .get("uuid")
        .and_then(|v| v.as_str())
        .ok_or_else(|| CommandError::Store("row missing uuid".into()))?;
    let cols = table_columns(conn, entity);
    let remote_updated = row.get("updated_at").and_then(|v| v.as_str()).unwrap_or("");

    let local_updated: Option<Option<String>> = conn
        .query_row(
            &format!("SELECT updated_at FROM {entity} WHERE uuid = ?1"),
            [uuid],
            |r| r.get::<_, Option<String>>(0),
        )
        .ok();
    if let Some(local_updated) = local_updated {
        let newer = local_updated.as_deref().map(|l| remote_updated > l).unwrap_or(true);
        if !newer {
            return Ok("skipped");
        }
        // UPDATE: only columns present in the payload, skip PK; uuid last.
        let mut sets: Vec<String> = Vec::new();
        let mut values: Vec<rusqlite::types::Value> = Vec::new();
        for c in &cols {
            if *c == "id" || *c == "uuid" {
                continue;
            }
            if let Some(v) = row.get(c.as_str()) {
                sets.push(format!("{c} = ?{}", values.len() + 1));
                values.push(json_to_sql(c, v));
            }
        }
        if sets.is_empty() {
            return Ok("skipped");
        }
        values.push(SVText(uuid));
        let sql = format!(
            "UPDATE {entity} SET {} WHERE uuid = ?{}",
            sets.join(", "),
            values.len()
        );
        let mut stmt = conn.prepare(&sql)?;
        stmt.execute(rusqlite::params_from_iter(values.iter()))?;
        Ok("updated")
    } else {
        let insert_cols: Vec<&String> = cols.iter().filter(|c| row.get(c.as_str()).is_some()).collect();
        let names = insert_cols
            .iter()
            .map(|c| c.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        let placeholders = (1..=insert_cols.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "INSERT OR IGNORE INTO {entity} ({names}) VALUES ({placeholders})"
        );
        let mut stmt = conn.prepare(&sql)?;
        let values: Vec<rusqlite::types::Value> = insert_cols
            .iter()
            .map(|c| json_to_sql(c, &row.get(c.as_str()).unwrap_or(&Value::Null)))
            .collect();
        stmt.execute(rusqlite::params_from_iter(values.iter()))?;
        Ok("inserted")
    }
}

/// JSON → SQLite value (booleans→ints, null→NULL, dates pass as TEXT).
fn json_to_sql(col: &str, v: &Value) -> rusqlite::types::Value {
    use rusqlite::types::Value as SV;
    match v {
        Value::Null => SV::Null,
        Value::Bool(b) => SV::Integer(*b as i64),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                SV::Integer(i)
            } else {
                SV::Real(n.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(s) => SV::Text(s.clone()),
        other => {
            let _ = col;
            SV::Text(other.to_string())
        }
    }
}

/// uuid param helper (avoid double-wrap confusion in params_from_iter).
fn SVText(s: &str) -> rusqlite::types::Value {
    rusqlite::types::Value::Text(s.to_string())
}

// ---------------------------------------------------------------------------
// Public loop
// ---------------------------------------------------------------------------

#[derive(serde::Serialize)]
pub struct SyncRunResult {
    pub pulled: i64,
    pub pushed: i64,
    pub tombstones: i64,
    pub entities: Vec<(String, &'static str)>,
}

/// One full sync run: session → per-entity pull → outbox push.
pub fn run(state: &AppState) -> Result<SyncRunResult, CommandError> {
    let host = setting_get(state, "sync_host").ok_or_else(|| CommandError::invalid("not paired"))?;
    let port: u16 = setting_get(state, "sync_port")
        .and_then(|p| p.parse().ok())
        .unwrap_or(18766);
    let engine = Engine::new(host, port)?;

    let session = match setting_get(state, "sync_session") {
        Some(s) => s,
        None => open_session(state)?,
    };
    let _ = session;

    let mut pulled = 0;
    let mut tombstones = 0;
    let mut entities = Vec::new();

    // Pull per entity, paging until an empty page (desktop pages at 300).
    for entity in PULL_ENTITIES {
        let cursor_key = format!("sync_cursor_{entity}");
        let mut cursor = setting_get(state, &cursor_key).unwrap_or_default();
        loop {
            let result = sealed_request(
                state,
                &engine,
                "/changes",
                json!({ "cursor": cursor, "entity": entity }),
            )?;
            let items = result["items"].as_array().cloned().unwrap_or_default();
            let tombs = result["tombstones"].as_array().cloned().unwrap_or_default();
            {
                let conn = state.db.lock().unwrap();
                for row in &items {
                    if apply_row(&conn, entity, row)? != "skipped" {
                        pulled += 1;
                    }
                }
                for t in &tombs {
                    let uuid = t["uuid"].as_str().unwrap_or_default();
                    conn.execute(
                        &format!("DELETE FROM {entity} WHERE uuid = ?1"), // entity from const list
                        [uuid],
                    )
                    .ok();
                    tombstones += 1;
                }
                if *entity == "entries" || *entity == "notes" {
                    let _ = fts::rebuild_all(&conn);
                }
            }
            let new_cursor = result["cursor"].as_str().unwrap_or("").to_string();
            let page_full = items.len() >= 300;
            if !new_cursor.is_empty() {
                cursor = new_cursor.clone();
                setting_set(state, &cursor_key, &cursor);
            }
            entities.push((entity.to_string(), "pulled"));
            if !page_full {
                break;
            }
        }
    }

    // Push: drain the outbox (v1: entries/notes ops; attachments sync pull-only).
    let mut pushed = 0;
    pushed_total(state, &engine, &mut pushed);

    Ok(SyncRunResult { pulled, pushed, tombstones, entities })
}

fn pushed_total(state: &AppState, engine: &Engine, pushed: &mut i64) {
    // Collect pending ops, then release the DB lock for the HTTP round-trips.
    let rows: Vec<(i64, String, String, Option<i64>, String, Option<String>)> = {
        let conn = state.db.lock().unwrap();
        let mut stmt = match conn.prepare(
            "SELECT id, entity, op, local_id, payload, base_updated_at
             FROM sync_outbox ORDER BY id LIMIT 200",
        ) {
            Ok(s) => s,
            Err(_) => return,
        };
        stmt.query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
        })
        .map(|m| m.filter_map(Result::ok).collect())
        .unwrap_or_default()
    };

    for (id, entity, op, local_id, payload, base) in rows {
        if entity != "entries" && entity != "notes" {
            continue;
        }
        let local_id = match local_id {
            Some(l) => l,
            None => continue,
        };
        // Build the push payload from the local row (content+meta groups).
        let payload_body = {
            let conn = state.db.lock().unwrap();
            let uuid: Option<String> = conn
                .query_row(&format!("SELECT uuid FROM {entity} WHERE id = ?1"), [local_id], |r| {
                    r.get(0)
                })
                .ok();
            let Some(uuid) = uuid else { continue };
            let mut data = json!({});
            for col in ["body", "mood", "summary", "title", "entry_date"] {
                if let Ok(Some(v)) = conn.query_row(
                    &format!("SELECT {col} FROM {entity} WHERE id = ?1"),
                    [local_id],
                    |r| r.get::<_, Option<String>>(0),
                ) {
                    data[col] = json!(v);
                }
            }
            if op == "update" || op == "delete" {
                let deleted: i64 = conn
                    .query_row(
                        &format!("SELECT is_deleted FROM {entity} WHERE id = ?1"),
                        [local_id],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                data["is_deleted"] = json!(deleted != 0);
            }
            json!({
                "changes": [{
                    "entity": entity,
                    "op": op,
                    "uuid": uuid,
                    "field_group": "content",
                    "base_updated_at": base,
                    "data": data,
                    "payload": payload,
                }]
            })
        };

        match sealed_request(state, engine, "/push", payload_body) {
            Ok(_) => {
                let conn = state.db.lock().unwrap();
                conn.execute("DELETE FROM sync_outbox WHERE id = ?1", [id]).ok();
                *pushed += 1;
            }
            Err(e) => {
                log::warn!("push failed for outbox {id}: {e}");
                break; // stop pushing on failure; retry next run
            }
        }
    }
}
