//! The sync engine (Phase E) — the phone half of
//! `docs/plans/sync-protocol.md` v1, talking to the desktop's
//! `routers/sync.py`.
//!
//! Trust chain, byte-exact with the desktop's `sync_service.py`:
//!   P = PBKDF2-HMAC-SHA256(code, salt, 600k)      (pairing, both sides)
//!   session_key = HKDF-SHA256(P, client‖server nonce, "lifelogr-sync-session-v1")
//!   envelope = {v:1, nonce, ct} AES-256-GCM, AAD = "{device_id}:{counter}"
//!   responses: AAD = "resp:{session_id}:{resp_counter}"
//!
//! Sessions live only for the duration of one sync run (the desktop holds
//! them in memory too, 60-minute TTL): every `sync_run_now` opens a fresh
//! session, runs bootstrap-or-pull, drains the outbox, reconciles the media
//! manifest, and writes the sync log. Kill-and-resume at any point is safe:
//! cursors only advance after a fully-applied page and apply is idempotent
//! by uuid.

pub mod apply;
pub mod crypto;
pub mod media;
pub mod push;
pub mod transport;

use crate::util;
use serde_json::{json, Value};

use crate::error::{CmdResult, WireError};
use crate::store::Store;
use transport::SyncTransport;

/// The sync command surface — dispatched through [`dispatch`] the same way
/// `commands::dispatch` serves the store commands. Transport-dependent on
/// purpose: the shell passes its HTTP implementation, the tests a fake
/// desktop. `media_dir` is where pulled media files land (the shell's app
/// data dir); pass `None` in tests.
pub fn dispatch(
    store: &Store,
    transport: &dyn SyncTransport,
    media_dir: Option<&std::path::Path>,
    command: &str,
    args: &Value,
) -> CmdResult {
    match command {
        "sync_pair" => pair(store, transport, args),
        "sync_status" => status(store),
        "sync_forget" => forget(store),
        "sync_run_now" => run_now(store, transport, media_dir),
        "sync_log" => log_list(store, args),
        "sync_conflicts" => conflicts(store),
        "sync_conflict_resolve" => conflict_resolve(store, args),
        "sync_media_status" => media::status(store),
        "sync_media_pull" => media::pull_file(store, transport, media_dir, args),
        "sync_media_sync_files" => media::sync_files(store, transport, media_dir, args),
        "entries_decrypt" => entries_decrypt(store, args),
        "notes_decrypt" => notes_decrypt(store, args),
        "entries_encrypt" => encrypt_item(store, "entries", args, true),
        "notes_encrypt" => encrypt_item(store, "notes", args, false),
        "entries_encryption_status" => encryption_status(store, "entries", args),
        "notes_encryption_status" => encryption_status(store, "notes", args),
        "encrypt_text" => free_text_crypto(store, args, true),
        "decrypt_text" => free_text_crypto(store, args, false),
        "applock_is_set" => applock_is_set(store),
        "applock_set" => applock_set(store, args),
        "applock_verify" => applock_verify(store, args),
        "events_notify_plan" => events_notify_plan(store),
        "events_notify_stamped" => events_notify_stamped(store, args),
        "wipe_device_data" => wipe_device_data(store),
        other => Err(WireError::not_found(format!(
            "unknown sync command: {other}"
        ))),
    }
}

/// Every sync command name (the shell's route table).
pub const COMMANDS: &[&str] = &[
    "sync_pair",
    "sync_status",
    "sync_forget",
    "sync_run_now",
    "sync_log",
    "sync_conflicts",
    "sync_conflict_resolve",
    "sync_media_status",
    "sync_media_pull",
    "sync_media_sync_files",
    "entries_decrypt",
    "notes_decrypt",
    "entries_encrypt",
    "notes_encrypt",
    "entries_encryption_status",
    "notes_encryption_status",
    "encrypt_text",
    "decrypt_text",
    "applock_is_set",
    "applock_set",
    "applock_verify",
    "events_notify_plan",
    "events_notify_stamped",
    "wipe_device_data",
];

// ── Persisted pairing state (settings table — app-local, never synced) ─────

fn get_setting(conn: &rusqlite::Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| {
        r.get(0)
    })
    .ok()
}

fn set_setting(conn: &rusqlite::Connection, key: &str, value: &str) -> Result<(), WireError> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        rusqlite::params![key, value],
    )
    .map_err(WireError::from)?;
    Ok(())
}

struct Config {
    host: String,
    port: i64,
    device_id: i64,
    secret_hex: String,
    device_name: String,
    bootstrapped: bool,
}

fn load_config(conn: &rusqlite::Connection) -> Option<Config> {
    let host = get_setting(conn, "sync.host")?;
    let port: i64 = get_setting(conn, "sync.port")?.parse().ok()?;
    let device_id: i64 = get_setting(conn, "sync.device_id")?.parse().ok()?;
    let secret_hex = get_setting(conn, "sync.secret")?;
    let device_name = get_setting(conn, "sync.device_name").unwrap_or_else(|| "phone".into());
    let bootstrapped = get_setting(conn, "sync.bootstrapped").as_deref() == Some("1");
    Some(Config {
        host,
        port,
        device_id,
        secret_hex,
        device_name,
        bootstrapped,
    })
}

fn require_config(conn: &rusqlite::Connection) -> Result<Config, WireError> {
    load_config(conn).ok_or_else(|| WireError::conflict("not paired — pair with the desktop first"))
}

// ── Session + enveloped request round-trip ─────────────────────────────────

struct Session {
    id: String,
    key: [u8; 32],
    /// Request counter — strictly monotonic per session (replay guard).
    counter: u64,
    /// Response counter — the desktop's seal side of the same namespace.
    resp_counter: u64,
}

/// A one-run engine. Constructed by [`run_now`] / [`media`] commands; owns
/// the open session and the enveloped-request plumbing.
pub(crate) struct Engine<'a> {
    cfg: Config,
    secret: Vec<u8>,
    session: Session,
    transport: &'a dyn SyncTransport,
}

impl<'a> Engine<'a> {
    pub(crate) fn open(store: &Store, transport: &'a dyn SyncTransport) -> Result<Self, WireError> {
        let (cfg, secret) = {
            let conn = store.conn();
            let cfg = require_config(&conn)?;
            let secret = hex::decode(&cfg.secret_hex)
                .map_err(|_| WireError::internal("stored pairing secret is corrupt"))?;
            (cfg, secret)
        };
        // Session open happens outside the store lock — never hold the
        // connection mutex across network I/O.
        let client_nonce = crypto::random_bytes(16);
        let client_nonce_b64 = b64_encode(&client_nonce);
        let proof = crypto::proof_of(&secret, &client_nonce_b64);
        let url = format!("http://{}:{}/api/v1/sync/session/open", cfg.host, cfg.port);
        let (status, body) = transport
            .post_json(
                &url,
                &[],
                &json!({
                    "device_id": cfg.device_id,
                    "client_nonce": client_nonce_b64,
                    "proof": proof,
                }),
            )
            .map_err(wire_network)?;
        check_status(status, &body)?;
        let session_id = body
            .get("session_id")
            .and_then(Value::as_str)
            .ok_or_else(|| WireError::internal("session/open response missing session_id"))?
            .to_string();
        let server_nonce_b64 = body
            .get("server_nonce")
            .and_then(Value::as_str)
            .ok_or_else(|| WireError::internal("session/open response missing server_nonce"))?;
        let server_nonce = b64_decode(server_nonce_b64)
            .map_err(|_| WireError::internal("session/open server_nonce is not base64"))?;
        let key = crypto::hkdf_session_key(&secret, &client_nonce, &server_nonce);
        Ok(Self {
            cfg,
            secret,
            session: Session {
                id: session_id,
                key,
                counter: 0,
                resp_counter: 0,
            },
            transport,
        })
    }

    pub(crate) fn base_url(&self) -> String {
        format!("http://{}:{}/api/v1/sync", self.cfg.host, self.cfg.port)
    }

    pub(crate) fn session_id(&self) -> &str {
        &self.session.id
    }

    /// One enveloped request/response exchange. `path` is the route segment
    /// AFTER `/api/v1/sync/` (no leading slash — a leading slash would join
    /// into `//changes`, which the desktop's router 404s).
    pub(crate) fn call(&mut self, path: &str, payload: &Value) -> Result<Value, WireError> {
        self.session.counter += 1;
        let aad = format!("{}:{}", self.cfg.device_id, self.session.counter);
        let mut envelope = crypto::seal(&self.session.key, &aad, payload);
        // The replay guard rides the envelope body itself (the desktop's
        // open_session_envelope reads envelope["counter"]).
        envelope["counter"] = serde_json::json!(self.session.counter);
        let url = format!("{}/{}", self.base_url(), path);
        let headers = vec![("X-Sync-Session".to_string(), self.session.id.clone())];
        let (status, body) = self
            .transport
            .post_json(&url, &headers, &envelope)
            .map_err(wire_network)?;
        check_status(status, &body)?;
        self.session.resp_counter += 1;
        let resp_aad = format!(
            "resp:{}:{}",
            self.session.session_id_for_aad(),
            self.session.resp_counter
        );
        crypto::open_envelope(&self.session.key, &resp_aad, &body)
            .map_err(|e| WireError::internal(format!("sync response envelope: {e}")))
    }

    /// The HMAC proof for the raw media-pull route.
    fn media_proof(&self, uuid: &str) -> String {
        crypto::proof_of(&self.secret, &format!("media:{}:{}", uuid, self.session.id))
    }
}

impl Session {
    fn session_id_for_aad(&self) -> &str {
        &self.id
    }
}

fn b64_encode(data: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(data)
}

fn b64_decode(text: &str) -> Result<Vec<u8>, base64::DecodeError> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(text)
}

fn wire_network(e: String) -> WireError {
    WireError::internal(format!("sync transport: {e}"))
}

fn check_status(status: u16, body: &Value) -> Result<(), WireError> {
    if (200..300).contains(&status) {
        return Ok(());
    }
    let detail = body
        .get("detail")
        .and_then(Value::as_str)
        .unwrap_or("sync request failed")
        .to_string();
    Err(WireError {
        status: 502,
        detail: format!("desktop said {status}: {detail}"),
    })
}

// ── Pairing ────────────────────────────────────────────────────────────────

fn pair(store: &Store, transport: &dyn SyncTransport, args: &Value) -> CmdResult {
    let host = args
        .get("host")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("host is required"))?
        .trim()
        .trim_start_matches("http://")
        .to_string();
    let port = args
        .get("port")
        .and_then(Value::as_i64)
        .ok_or_else(|| WireError::validation("port is required"))?;
    let code = args
        .get("code")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("code is required"))?;
    let device_name = args
        .get("deviceName")
        .and_then(Value::as_str)
        .unwrap_or("phone")
        .chars()
        .take(100)
        .collect::<String>();
    if !(1..=65535).contains(&port) {
        return Err(WireError::validation("port must be 1-65535"));
    }

    // 1. Open the pairing window on the desktop (the code comes from the
    //    desktop's own screen — a LAN caller never receives it).
    let url = format!("http://{host}:{port}/api/v1/sync/pair/init");
    let (status, body) = transport
        .post_json(&url, &[], &json!({ "device_name": device_name }))
        .map_err(wire_network)?;
    check_status(status, &body)?;
    let pairing_id = body
        .get("pairing_id")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::internal("pair/init response missing pairing_id"))?
        .to_string();
    let salt = body
        .get("salt")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::internal("pair/init response missing salt"))?
        .to_string();

    // 2. Derive the shared secret and prove knowledge of the code.
    let secret = crypto::derive_pairing_secret(code, &salt).map_err(WireError::validation)?;
    let proof = crypto::proof_of(&secret, &format!("{pairing_id}:{device_name}"));
    let url = format!("http://{host}:{port}/api/v1/sync/pair/confirm");
    let (status, body) = transport
        .post_json(
            &url,
            &[],
            &json!({
                "pairing_id": pairing_id,
                "code": code,
                "proof": proof,
            }),
        )
        .map_err(wire_network)?;
    check_status(status, &body)?;
    let device_id = body
        .get("device_id")
        .and_then(Value::as_i64)
        .ok_or_else(|| WireError::internal("pair/confirm response missing device_id"))?;
    // The desktop confirms the KDF round-tripped — verify it locally too.
    let kdf_confirmation = body
        .get("kdf_confirmation")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::internal("pair/confirm response missing kdf_confirmation"))?;
    if !crypto::hex_eq(kdf_confirmation, &crypto::proof_of(&secret, "confirmed")) {
        return Err(WireError::conflict(
            "pairing confirmation mismatch — the desktop did not derive the same secret",
        ));
    }

    // 3. Persist the pairing (the secret never leaves the phone again
    //    except as HMAC proofs / HKDF input).
    let guard = store.conn();
    let conn: &rusqlite::Connection = &guard;
    set_setting(conn, "sync.host", &host)?;
    set_setting(conn, "sync.port", &port.to_string())?;
    set_setting(conn, "sync.device_id", &device_id.to_string())?;
    set_setting(conn, "sync.secret", &hex::encode(secret))?;
    set_setting(conn, "sync.device_name", &device_name)?;
    set_setting(conn, "sync.bootstrapped", "0")?;
    set_setting(conn, "sync.last_result", "paired")?;
    Ok(json!({ "device_id": device_id, "host": host, "port": port }))
}

// ── The run: bootstrap or pull, then drain, then media manifest ────────────

/// Serializes sync runs: two overlapping `sync_run_now` calls would drain
/// the same outbox batch and race their id_map/conflict writes.
static RUN_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn run_now(
    store: &Store,
    transport: &dyn SyncTransport,
    _media_dir: Option<&std::path::Path>,
) -> CmdResult {
    let _guard = RUN_LOCK.lock().expect("sync run lock poisoned");
    let mut engine = Engine::open(store, transport)?;

    // First run per device fetches the desktop's media key inside the
    // envelope (protocol §1 — D2). Kept for the LLM1 media codec (Phase D).
    {
        let conn = store.conn();
        if get_setting(&conn, "sync.media_secret").is_none() {
            drop(conn);
            let resp = engine.call("secret/media", &json!({}))?;
            if let Some(k) = resp.get("secret_key").and_then(Value::as_str) {
                let conn = store.conn();
                set_setting(&conn, "sync.media_secret", k)?;
            }
        }
    }

    let (pulled, tombstones, skipped) = if engine.cfg.bootstrapped {
        pull_all(store, &mut engine)?
    } else {
        // An older desktop can 500 mid-bootstrap (the junction pagination
        // fix is desktop-side) — bootstrap degrades internally to the
        // keyset pull: counts and FK-pending rows are preserved, and every
        // entity that did not bootstrap keeps its empty cursor and re-pulls.
        bootstrap(store, &mut engine)?
    };
    let pushed = push::drain(store, &mut engine)?;
    let media_items = media::reconcile_manifest(store, &mut engine)?;

    let conn = store.conn();
    set_setting(&conn, "sync.bootstrapped", "1")?;
    set_setting(
        &conn,
        "sync.last_result",
        &if skipped.is_empty() {
            format!(
                "ok: pulled {}, pushed {}, tombstones {}, media {}",
                pulled, pushed, tombstones, media_items
            )
        } else {
            // A partial run must never read as a clean success — the
            // skipped entities retry on the next sync.
            format!(
                "partial (skipped {}): pulled {}, pushed {}, tombstones {}, media {}",
                skipped.join(", "),
                pulled,
                pushed,
                tombstones,
                media_items
            )
        },
    )?;
    log_sync(
        &conn,
        "run",
        "",
        pulled,
        &format!("pushed {pushed}, media {media_items}"),
    )?;
    drop(conn);
    Ok(json!({
        "pulled": pulled,
        "pushed": pushed,
        "tombstones": tombstones,
        "media": media_items,
    }))
}

/// Keyset pull for every entity: page until the desktop returns an empty
/// page, advancing the cursor only after the page applies.
fn pull_all(
    store: &Store,
    engine: &mut Engine,
) -> Result<(u64, u64, Vec<&'static str>), WireError> {
    let mut pulled = 0u64;
    let mut tombstones = 0u64;
    let mut skipped: Vec<&'static str> = Vec::new();
    // FK-pending rows per entity — retried once after every entity has
    // paged (the parent may arrive in a LATER entity of this same run).
    let mut pending: Vec<(&'static str, Vec<Value>)> = Vec::new();
    for entity in apply::APPLY_ORDER {
        let mut entity_pending: Vec<Value> = Vec::new();
        loop {
            let cursor = {
                let conn = store.conn();
                sync_cursor(&conn, entity)
            };
            // The tombstone high-water mark pages deletions independently of
            // the entity cursors — a purge mid-pull can no longer strand
            // tombstones behind every advanced cursor.
            let tomb_cursor = {
                let conn = store.conn();
                sync_cursor(&conn, "__tombstones")
            };
            // A skipped parent's dependents skip too: applying children
            // against a missing parent nulls their FKs (the shape heals on
            // the parent's next change, but links land broken).
            if apply::depends_on_skipped(entity, &skipped) {
                log_sync(
                    &store.conn(),
                    "pull-skip",
                    entity,
                    0,
                    "parent entity was skipped this run",
                )?;
                skipped.push(entity);
                // Leave this entity's paging loop (and its cursor untouched —
                // it retries next run). `continue` would re-enter the PAGING
                // loop with the guard still true: an infinite spin.
                break;
            }
            let resp = match engine.call(
                "changes",
                &json!({ "cursor": cursor, "entity": entity, "tombstone_cursor": tomb_cursor }),
            ) {
                Ok(r) => r,
                Err(e) => {
                    // Per-entity resilience: an older desktop may not serve
                    // this entity (400) or may 500 on it — one bad entity
                    // must not fail the whole sync run.
                    log_sync(
                        &store.conn(),
                        "pull-skip",
                        entity,
                        0,
                        &format!("entity skipped: {e}"),
                    )?;
                    skipped.push(entity);
                    break;
                }
            };
            let items = resp
                .get("items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let page_tombstones = resp
                .get("tombstones")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let page_cursor = resp
                .get("cursor")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if items.is_empty() && page_tombstones.is_empty() {
                break;
            }
            // One transaction per entity page — kill-mid-page re-pulls it.
            {
                let mut guard = store.conn();
                let tx = guard.transaction().map_err(WireError::from)?;
                let (stats, _boundary, page_pending) =
                    apply::apply_items(&tx, entity, &items, false)?;
                let t = apply::apply_tombstones(&tx, &page_tombstones)?;
                let tomb_new = resp
                    .get("tombstone_cursor")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let tomb_prev = sync_cursor(&tx, "__tombstones");
                if tomb_new > tomb_prev.as_str() {
                    set_sync_cursor(&tx, "__tombstones", tomb_new)?;
                }
                set_sync_cursor(&tx, entity, &page_cursor)?;
                log_sync(
                    &tx,
                    "pull",
                    entity,
                    stats.applied + stats.skipped,
                    &format!(
                        "{} applied, {} skipped, {} pending",
                        stats.applied, stats.skipped, stats.pending
                    ),
                )?;
                tx.commit().map_err(WireError::from)?;
                pulled += stats.applied;
                tombstones += t;
                entity_pending.extend(page_pending);
            }
            if items.is_empty() {
                break; // a tombstones-only page: no rows to advance past
            }
        }
        if !entity_pending.is_empty() {
            pending.push((entity, entity_pending));
        }
    }
    if !pending.is_empty() {
        let mut guard = store.conn();
        let tx = guard.transaction().map_err(WireError::from)?;
        for (entity, rows) in &pending {
            let stats = apply::retry_pending(&tx, entity, rows)?;
            pulled += stats.applied;
            log_sync(
                &tx,
                "pull-retry",
                entity,
                rows.len() as u64,
                &format!("{} applied after parents landed", stats.applied),
            )?;
        }
        tx.commit().map_err(WireError::from)?;
    }
    Ok((pulled, tombstones, skipped))
}

/// First sync: the logical JSON dump, `after_id`-paginated per entity (the
/// delete-proof mode the desktop documents for Phase E).
fn bootstrap(
    store: &Store,
    engine: &mut Engine,
) -> Result<(u64, u64, Vec<&'static str>), WireError> {
    let resp = engine.call("bootstrap/manifest", &json!({}))?;
    let entities = resp
        .get("entities")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let mut pulled = 0u64;
    // FK-pending rows per entity — retried once after every entity paged.
    let mut pending: Vec<(&'static str, Vec<Value>)> = Vec::new();
    // Set when a bootstrap page fails: degrade to the keyset pull for every
    // entity that never bootstrapped (older desktops 500 on junction
    // pages; /changes works on every version since v1).
    let mut fallback = false;
    for entity in apply::APPLY_ORDER {
        if fallback {
            // Remaining entities keep their (empty) cursor — the pull
            // below fetches them.
            break;
        }
        let count = entities.get(*entity).and_then(Value::as_i64).unwrap_or(0);
        if count == 0 {
            let conn = store.conn();
            set_sync_cursor(&conn, entity, "")?;
            continue;
        }
        // Cursor for the next page, in the desktop's own shape: an int for
        // single-key entities, the junction string "k0,k1" for entry_tags /
        // note_tags. Reading it as i64 silently ended junction bootstrap
        // after page 1 (every link past ~200 lost until it next changes).
        let mut after_id: Option<Value> = None;
        let mut boundary = String::new();
        let mut entity_pending: Vec<Value> = Vec::new();
        loop {
            let mut payload = json!({ "offset": 0, "limit": 200 });
            if let Some(a) = &after_id {
                payload["after_id"] = a.clone();
            }
            let resp = match engine.call(&format!("bootstrap/{entity}"), &payload) {
                Ok(r) => r,
                Err(e) => {
                    log_sync(
                        &store.conn(),
                        "bootstrap-fallback",
                        entity,
                        0,
                        &format!("bootstrap page failed ({e}); degrading to keyset pull"),
                    )?;
                    fallback = true;
                    break;
                }
            };
            let items = resp
                .get("items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            // Keep the desktop's next_after_id verbatim (int or "k0,k1"); a
            // page whose cursor does not advance ends the loop so a buggy or
            // hostile desktop cannot page forever.
            let next: Option<Value> = resp
                .get("next_after_id")
                .filter(|v| !v.is_null())
                .cloned()
                .filter(|v| Some(v) != after_id.as_ref());
            if items.is_empty() {
                break;
            }
            {
                let mut guard = store.conn();
                let tx = guard.transaction().map_err(WireError::from)?;
                let (stats, page_boundary, page_pending) =
                    apply::apply_items(&tx, entity, &items, false)?;
                if let Some(b) = page_boundary {
                    boundary = b;
                }
                entity_pending.extend(page_pending);
                log_sync(
                    &tx,
                    "bootstrap",
                    entity,
                    items.len() as u64,
                    &format!("{} applied, {} skipped", stats.applied, stats.skipped),
                )?;
                tx.commit().map_err(WireError::from)?;
                pulled += stats.applied;
            }
            if next.is_none() {
                break;
            }
            after_id = next;
        }
        // Resume the keyset pull exactly after the bootstrapped snapshot.
        {
            let conn = store.conn();
            set_sync_cursor(&conn, entity, &boundary)?;
        }
        if !entity_pending.is_empty() {
            pending.push((entity, entity_pending));
        }
    }
    // The FK-pending retry runs BEFORE any fallback so buffered rows are
    // never dropped (their entities' cursors already advanced).
    if !pending.is_empty() {
        let mut guard = store.conn();
        let tx = guard.transaction().map_err(WireError::from)?;
        for (entity, rows) in &pending {
            let stats = apply::retry_pending(&tx, entity, rows)?;
            pulled += stats.applied;
            log_sync(
                &tx,
                "bootstrap-retry",
                entity,
                rows.len() as u64,
                &format!("{} applied after parents landed", stats.applied),
            )?;
        }
        tx.commit().map_err(WireError::from)?;
    }
    if fallback {
        // The counts from the bootstrap so far carry into the pull's.
        let (p, t, skipped) = pull_all(store, engine)?;
        return Ok((pulled + p, t, skipped));
    }
    Ok((pulled, 0, Vec::new()))
}

fn sync_cursor(conn: &rusqlite::Connection, entity: &str) -> String {
    conn.query_row(
        "SELECT cursor FROM sync_state WHERE entity = ?1",
        [entity],
        |r| r.get(0),
    )
    .unwrap_or_default()
}

fn set_sync_cursor(
    conn: &rusqlite::Connection,
    entity: &str,
    cursor: &str,
) -> Result<(), WireError> {
    conn.execute(
        "INSERT INTO sync_state (entity, cursor, last_sync_at) VALUES (?1, ?2, CURRENT_TIMESTAMP) \
         ON CONFLICT(entity) DO UPDATE SET cursor = excluded.cursor, \
         last_sync_at = excluded.last_sync_at",
        rusqlite::params![entity, cursor],
    )
    .map_err(WireError::from)?;
    Ok(())
}

fn log_sync(
    conn: &rusqlite::Connection,
    direction: &str,
    entity: &str,
    count: u64,
    detail: &str,
) -> Result<(), WireError> {
    conn.execute(
        "INSERT INTO sync_log (direction, entity, count, detail) VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![direction, entity, count, detail],
    )
    .map_err(WireError::from)?;
    // Keep the activity screen bounded: the newest 500 rows.
    conn.execute(
        "DELETE FROM sync_log WHERE id < (SELECT COALESCE(MAX(id), 0) - 500 FROM sync_log)",
        [],
    )
    .map_err(WireError::from)?;
    Ok(())
}

// ── Status / forget / log / conflicts ───────────────────────────────────────

fn status(store: &Store) -> CmdResult {
    let conn = store.conn();
    let cfg = load_config(&conn);
    let pending_outbox: i64 = conn
        .query_row("SELECT COUNT(*) FROM sync_outbox", [], |r| r.get(0))
        .unwrap_or(0);
    let conflicts: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM merge_markers WHERE resolved = 0",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let last_sync_at: Option<String> = conn
        .query_row("SELECT MAX(at) FROM sync_log", [], |r| r.get(0))
        .unwrap_or(None);
    match cfg {
        None => Ok(json!({
            "paired": false, "host": Value::Null, "port": Value::Null,
            "last_result": Value::Null, "last_sync_at": last_sync_at,
            "pending_outbox": pending_outbox, "conflicts": conflicts,
        })),
        Some(c) => Ok(json!({
            "paired": true,
            "host": c.host,
            "port": c.port,
            "device_id": c.device_id,
            "device_name": c.device_name,
            "bootstrapped": c.bootstrapped,
            "last_result": get_setting(&conn, "sync.last_result"),
            "last_sync_at": last_sync_at,
            "pending_outbox": pending_outbox,
            "conflicts": conflicts,
        })),
    }
}

fn forget(store: &Store) -> CmdResult {
    let conn = store.conn();
    for key in [
        "sync.host",
        "sync.port",
        "sync.device_id",
        "sync.secret",
        "sync.device_name",
        "sync.bootstrapped",
        "sync.media_secret",
        "sync.last_result",
    ] {
        conn.execute("DELETE FROM settings WHERE key = ?1", [key])
            .map_err(WireError::from)?;
    }
    // The remote_id mappings and pull cursors are DESKTOP-SCOPED: a later
    // pair with a different desktop assigns its own ids, and stale
    // mappings would collide (remote_id is UNIQUE). The user's local rows
    // stay untouched — the next bootstrap re-maps by uuid.
    for table in [
        "tags",
        "templates",
        "note_folders",
        "entries",
        "notes",
        "note_pages",
        "events",
        "tasks",
        "entry_events",
        "entry_prompts",
        "entry_sentiments",
        "media",
        "voice_recordings",
        "note_media",
    ] {
        conn.execute(
            &format!("UPDATE {table} SET remote_id = NULL WHERE remote_id IS NOT NULL"),
            [],
        )
        .map_err(WireError::from)?;
    }
    conn.execute(
        "UPDATE entry_tags SET remote_id = NULL WHERE remote_id IS NOT NULL",
        [],
    )
    .map_err(WireError::from)?;
    conn.execute("DELETE FROM sync_state", [])
        .map_err(WireError::from)?;
    conn.execute("DELETE FROM media_files", [])
        .map_err(WireError::from)?;
    Ok(Value::Null)
}

fn log_list(store: &Store, args: &Value) -> CmdResult {
    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(50)
        .clamp(1, 500);
    let conn = store.conn();
    let mut stmt = conn
        .prepare(
            "SELECT direction, entity, count, detail, at FROM sync_log \
             ORDER BY id DESC LIMIT ?1",
        )
        .map_err(WireError::from)?;
    let rows = stmt
        .query_map([limit], |r| {
            Ok(json!({
                "direction": r.get::<_, String>(0)?,
                "entity": r.get::<_, Option<String>>(1)?,
                "count": r.get::<_, i64>(2)?,
                "detail": r.get::<_, Option<String>>(3)?,
                "at": r.get::<_, String>(4)?,
            }))
        })
        .map_err(WireError::from)?;
    let items: Vec<Value> = rows.filter_map(Result::ok).collect();
    Ok(Value::Array(items))
}

fn conflicts(store: &Store) -> CmdResult {
    let conn = store.conn();
    let mut stmt = conn
        .prepare(
            "SELECT id, entity, local_id, field_group, winner, loser, created_at \
             FROM merge_markers WHERE resolved = 0 ORDER BY id DESC",
        )
        .map_err(WireError::from)?;
    let rows = stmt
        .query_map([], |r| {
            let winner: String = r.get(4)?;
            let loser: String = r.get(5)?;
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "entity": r.get::<_, String>(1)?,
                "local_id": r.get::<_, i64>(2)?,
                "field_group": r.get::<_, String>(3)?,
                "winner": serde_json::from_str::<Value>(&winner)
                    .unwrap_or(Value::String(winner)),
                "loser": serde_json::from_str::<Value>(&loser)
                    .unwrap_or(Value::String(loser)),
                "created_at": r.get::<_, String>(6)?,
            }))
        })
        .map_err(WireError::from)?;
    let items: Vec<Value> = rows.filter_map(Result::ok).collect();
    Ok(Value::Array(items))
}

/// Resolve a conflict marker: `keep: "local"` (the desktop's version that
/// the pull already applied — drop the marker) or `keep: "phone"` (re-apply
/// the phone's losing version locally and enqueue a fresh push, which now
/// carries a current base_updated_at so it cannot re-conflict).
fn conflict_resolve(store: &Store, args: &Value) -> CmdResult {
    let id = args
        .get("id")
        .and_then(Value::as_i64)
        .ok_or_else(|| WireError::validation("id is required"))?;
    let keep = args
        .get("keep")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("keep is required"))?;
    if keep != "local" && keep != "phone" {
        return Err(WireError::validation("keep must be local|phone"));
    }
    let conn = store.conn();
    let marker: Option<(String, i64, String, String)> = conn
        .query_row(
            "SELECT entity, local_id, field_group, loser FROM merge_markers \
             WHERE id = ?1 AND resolved = 0",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })
        .map_err(WireError::from)?;
    let Some((entity, local_id, field_group, loser_json)) = marker else {
        return Err(WireError::not_found("conflict marker not found"));
    };
    if keep == "phone" {
        let data: Value = serde_json::from_str(&loser_json)
            .map_err(|_| WireError::internal("merge marker loser is not JSON"))?;
        apply_loser_locally(&conn, &entity, local_id, &field_group, &data)?;
        // Fresh outbox op with a current base — pushes cleanly.
        push::enqueue_outbox(
            &conn,
            &entity,
            local_id,
            "update",
            &field_group,
            None,
            &data,
        )?;
    } else {
        // keep = "local" (the desktop's winner): the pull LWW-skipped the
        // desktop row because the phone's edit is newer — revert the row's
        // updated_at to the marker's base so the NEXT pull applies the
        // desktop's version.
        let marker_row: Option<(String, String)> = conn
            .query_row(
                "SELECT winner, loser FROM merge_markers WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok();
        if let Some((winner_json, _)) = marker_row {
            let winner: Value = serde_json::from_str(&winner_json).unwrap_or_else(|_| json!({}));
            if let Some(base) = winner.get("base").and_then(Value::as_str) {
                if !base.is_empty() {
                    conn.execute(
                        &format!(
                            "UPDATE {entity} SET updated_at = ?1 WHERE id = ?2 \
                             AND updated_at > ?1"
                        ),
                        rusqlite::params![base, local_id],
                    )
                    .map_err(WireError::from)?;
                }
            }
        }
    }
    conn.execute("UPDATE merge_markers SET resolved = 1 WHERE id = ?1", [id])
        .map_err(WireError::from)?;
    Ok(Value::Null)
}

fn apply_loser_locally(
    conn: &rusqlite::Connection,
    entity: &str,
    local_id: i64,
    field_group: &str,
    data: &Value,
) -> Result<(), WireError> {
    let table = match entity {
        "entries" => "entries",
        "notes" => "notes",
        _ => return Err(WireError::validation("unsupported conflict entity")),
    };
    let allowed: &[&str] = match (entity, field_group) {
        ("entries", "content") => &["body", "mood", "summary"],
        ("entries", "meta") => &["title", "entry_date"],
        ("entries", "flags") => &["is_pinned", "is_deleted", "deleted_at"],
        ("notes", "content") => &["body"],
        ("notes", "meta") => &["title"],
        ("notes", "flags") => &["is_pinned", "is_deleted", "deleted_at"],
        _ => return Err(WireError::validation("unknown field group")),
    };
    let mut sets: Vec<String> = Vec::new();
    let mut vals: Vec<rusqlite::types::Value> = Vec::new();
    if let Some(obj) = data.as_object() {
        for k in allowed {
            if let Some(v) = obj.get(*k) {
                sets.push(format!("{k} = ?"));
                vals.push(json_to_sql(v));
            }
        }
    }
    if sets.is_empty() {
        return Ok(());
    }
    sets.push("updated_at = CURRENT_TIMESTAMP".into());
    vals.push(rusqlite::types::Value::Integer(local_id));
    conn.execute(
        &format!("UPDATE {table} SET {} WHERE id = ?", sets.join(", ")),
        rusqlite::params_from_iter(vals),
    )
    .map_err(WireError::from)?;
    Ok(())
}

fn json_to_sql(v: &Value) -> rusqlite::types::Value {
    use rusqlite::types::Value as SV;
    match v {
        Value::Null => SV::Null,
        Value::Bool(b) => SV::Integer(if *b { 1 } else { 0 }),
        Value::Number(n) => n
            .as_i64()
            .map(SV::Integer)
            .unwrap_or_else(|| SV::Real(n.as_f64().unwrap_or(0.0))),
        Value::String(s) => SV::Text(s.clone()),
        other => SV::Text(other.to_string()),
    }
}

// ── E7: encrypted-item read parity ─────────────────────────────────────────
//
// The desktop's decrypt endpoints persist the decryption; the phone mirrors
// that exactly (same KDF selection by the stored salt shape, same token
// format). FTS re-indexing is handled by the store's decrypt triggers.

fn entries_decrypt(store: &Store, args: &Value) -> CmdResult {
    let id = args
        .get("id")
        .and_then(Value::as_i64)
        .ok_or_else(|| WireError::validation("id is required"))?;
    let passphrase = args
        .get("passphrase")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("passphrase is required"))?;
    decrypt_item(store, "entries", id, passphrase, true)
}

fn notes_decrypt(store: &Store, args: &Value) -> CmdResult {
    let id = args
        .get("id")
        .and_then(Value::as_i64)
        .ok_or_else(|| WireError::validation("id is required"))?;
    let passphrase = args
        .get("passphrase")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("passphrase is required"))?;
    decrypt_item(store, "notes", id, passphrase, false)
}

fn decrypt_item(
    store: &Store,
    table: &str,
    id: i64,
    passphrase: &str,
    with_mood: bool,
) -> CmdResult {
    // Entries carry an encrypted mood alongside the body (the desktop's
    // encrypt_entry); notes have no mood column at all.
    /// (body, mood, salt, is_encrypted) — mood only for entries.
    type EncRow = (String, Option<String>, Option<String>, i64);
    let (row, has_mood): (Option<EncRow>, bool) = {
        let conn = store.conn();
        let r = if with_mood {
            conn.query_row(
                &format!(
                    "SELECT body, mood, encryption_salt, is_encrypted \
                     FROM {table} WHERE id = ?1"
                ),
                [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .map(Some)
            .or_else(no_rows_ok)
            .map_err(WireError::from)?
        } else {
            conn.query_row(
                &format!(
                    "SELECT body, encryption_salt, is_encrypted \
                     FROM {table} WHERE id = ?1"
                ),
                [id],
                |row| Ok((row.get(0)?, None, row.get(1)?, row.get(2)?)),
            )
            .map(Some)
            .or_else(no_rows_ok)
            .map_err(WireError::from)?
        };
        (r, with_mood)
    };
    let Some((body, mood, salt, is_encrypted)) = row else {
        return Err(WireError::not_found(format!("{table} row not found")));
    };
    if is_encrypted == 0 {
        return Err(WireError::validation("item is not encrypted"));
    }
    let key =
        crypto::derive_entry_key(passphrase, salt.as_deref()).map_err(WireError::validation)?;
    let plain_body =
        String::from_utf8(crypto::decrypt_entry_token(&body, &key).map_err(WireError::validation)?)
            .map_err(|_| WireError::validation("decrypted body is not UTF-8"))?;
    let plain_mood = match (&mood, has_mood) {
        (Some(m), true) => Some(
            String::from_utf8(crypto::decrypt_entry_token(m, &key).map_err(WireError::validation)?)
                .map_err(|_| WireError::validation("decrypted mood is not UTF-8"))?,
        ),
        _ => None,
    };
    // Mirror the desktop: persist the decryption in place. The FTS decrypt
    // trigger re-indexed the row already.
    let conn = store.conn();
    let base: Option<String> = conn
        .query_row(
            &format!("SELECT updated_at FROM {table} WHERE id = ?1"),
            [id],
            |r| r.get(0),
        )
        .ok();
    if has_mood {
        conn.execute(
            &format!(
                "UPDATE {table} SET body = ?1, mood = ?2, is_encrypted = 0, \
                 encrypted_at = NULL, encryption_salt = NULL, \
                 updated_at = CURRENT_TIMESTAMP WHERE id = ?3"
            ),
            rusqlite::params![plain_body, plain_mood, id],
        )
        .map_err(WireError::from)?;
        // The desktop's decrypt recomputes the denormalized word count —
        // stats/calendar SUMs must not stay zeroed.
        conn.execute(
            "UPDATE entries SET word_count = ?1 WHERE id = ?2",
            rusqlite::params![util::word_count(Some(&plain_body)), id],
        )
        .map_err(WireError::from)?;
    } else {
        conn.execute(
            &format!(
                "UPDATE {table} SET body = ?1, is_encrypted = 0, \
                 encrypted_at = NULL, encryption_salt = NULL, \
                 updated_at = CURRENT_TIMESTAMP WHERE id = ?2"
            ),
            rusqlite::params![plain_body, id],
        )
        .map_err(WireError::from)?;
    }
    // Sync outbox: the plaintext + the un-encrypted flag travel back so the
    // desktop's row converges.
    push::enqueue_outbox(
        &conn,
        table,
        id,
        "update",
        "content",
        base.as_deref(),
        &json!({ "body": plain_body, "mood": plain_mood }),
    )?;
    push::enqueue_outbox(
        &conn,
        table,
        id,
        "update",
        "flags",
        base.as_deref(),
        &json!({ "is_encrypted": false }),
    )?;
    Ok(json!({ "id": id, "decrypted": true }))
}

/// Map QueryReturnedNoRows to None, pass other errors through.
fn no_rows_ok<T>(e: rusqlite::Error) -> Result<Option<T>, rusqlite::Error> {
    match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        other => Err(other),
    }
}

// ── H5: on-phone encryption (the desktop's at-rest contract) ───────────────
//
// Mirror of EncryptionService.encrypt_entry/encrypt_note: scrypt v2 salt,
// AES-256-GCM tokens for body (+ mood for entries), title stays readable.
// The FTS encrypt triggers de-index the row. Encrypted rows do NOT push
// (the desktop's push contract carries plaintext only — the desktop's own
// row carries the same ciphertext after the next pull... no: the wire
// carries the stored row, ciphertext included, via PULL; phone→desktop
// pushes of an encrypted body are excluded by not enqueueing on encrypt).

fn encrypt_item(store: &Store, table: &str, args: &Value, with_mood: bool) -> CmdResult {
    let id = args
        .get("id")
        .and_then(Value::as_i64)
        .ok_or_else(|| WireError::validation("id is required"))?;
    let passphrase = args
        .get("passphrase")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("passphrase is required"))?;
    let conn = store.conn();
    // Read the row (body [+ mood]) — the table-specific column sets match
    // decrypt_item's.
    let (body, mood, is_encrypted): (String, Option<String>, i64) = if with_mood {
        conn.query_row(
            &format!("SELECT body, mood, is_encrypted FROM {table} WHERE id = ?1"),
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
    } else {
        conn.query_row(
            &format!("SELECT body, NULL as mood, is_encrypted FROM {table} WHERE id = ?1"),
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
    }
    .map_err(|_| WireError::not_found(format!("{table} row not found")))?;
    if is_encrypted != 0 {
        return Err(WireError::conflict("item is already encrypted"));
    }
    let salt = crypto::fresh_v2_salt();
    let key = crypto::derive_entry_key(passphrase, Some(&salt)).map_err(WireError::validation)?;
    let body_token = crypto::encrypt_entry_token(body.as_bytes(), &key);
    // The desktop encrypts a non-None mood regardless of emptiness —
    // decrypt must restore the empty string, not collapse it to NULL.
    let mood_token = mood
        .as_deref()
        .map(|m| crypto::encrypt_entry_token(m.as_bytes(), &key));
    // Snapshot PRE-WRITE updated_at (decrypt_item's order): the outbox base
    // must be what the phone last saw, or the desktop's conflict check can
    // never fire and a stale ciphertext silently overwrites a newer edit.
    let base: Option<String> = conn
        .query_row(
            &format!("SELECT updated_at FROM {table} WHERE id = ?1"),
            [id],
            |r| r.get(0),
        )
        .ok();
    if with_mood {
        conn.execute(
            &format!(
                "UPDATE {table} SET body = ?1, mood = ?2, is_encrypted = 1,                  encrypted_at = CURRENT_TIMESTAMP, encryption_salt = ?3,                  updated_at = CURRENT_TIMESTAMP WHERE id = ?4"
            ),
            rusqlite::params![body_token, mood_token, salt, id],
        )
    } else {
        conn.execute(
            &format!(
                "UPDATE {table} SET body = ?1, is_encrypted = 1,                  encrypted_at = CURRENT_TIMESTAMP, encryption_salt = ?2,                  updated_at = CURRENT_TIMESTAMP WHERE id = ?3"
            ),
            rusqlite::params![body_token, salt, id],
        )
    }
.map_err(WireError::from)?;
    // Word counts: ciphertext entry bodies count 0 (desktop rule) —
    // notes have no word_count column.
    let (flags_group, content_group) = if with_mood {
        conn.execute("UPDATE entries SET word_count = 0 WHERE id = ?1", [id])
            .map_err(WireError::from)?;
        ("entries", "content")
    } else {
        ("notes", "content")
    };
    let _ = flags_group;
    push::enqueue_outbox(
        &conn,
        table,
        id,
        "update",
        content_group,
        base.as_deref(),
        &json!({
            "body": body_token,
            "mood": mood_token,
        }),
    )?;
    push::enqueue_outbox(
        &conn,
        table,
        id,
        "update",
        "flags",
        base.as_deref(),
        &json!({ "is_encrypted": true }),
    )?;
    Ok(json!({
        "id": id,
        "is_encrypted": true,
        "encrypted_at": util::iso_ts(&now_ts(&conn)),
    }))
}

fn encryption_status(store: &Store, table: &str, args: &Value) -> CmdResult {
    let id = args
        .get("id")
        .and_then(Value::as_i64)
        .ok_or_else(|| WireError::validation("id is required"))?;
    let conn = store.conn();
    let row: (i64, Option<String>) = conn
        .query_row(
            &format!("SELECT is_encrypted, encrypted_at FROM {table} WHERE id = ?1"),
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| WireError::not_found(format!("{table} row not found")))?;
    let json_id = if table == "entries" {
        "entry_id"
    } else {
        "note_id"
    };
    Ok(json!({
        json_id: id,
        "is_encrypted": row.0 != 0,
        "encrypted_at": row.1.map(|e| util::iso_ts(&e)),
    }))
}

/// Free-text selection crypto (the editor's encrypt-selection tool): a
/// deterministic-salt key (the desktop's legacy KDF with salt=None) and the
/// same token format — the desktop's /encryption/encrypt-text contract.
fn free_text_crypto(store: &Store, args: &Value, encrypt: bool) -> CmdResult {
    let _ = store;
    let passphrase = args
        .get("passphrase")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("passphrase is required"))?;
    // The wire format is the desktop's self-describing envelope (a fresh
    // scrypt salt travels inside it).
    if encrypt {
        let text = args
            .get("text")
            .and_then(Value::as_str)
            .ok_or_else(|| WireError::validation("text is required"))?;
        let envelope = crypto::encrypt_free_text_envelope(text.as_bytes(), passphrase)
            .map_err(WireError::validation)?;
        Ok(json!({ "encrypted": envelope }))
    } else {
        let token = args
            .get("encrypted_text")
            .and_then(Value::as_str)
            .ok_or_else(|| WireError::validation("encrypted_text is required"))?;
        let plain =
            crypto::decrypt_free_text_envelope(token, passphrase).map_err(WireError::validation)?;
        let text = String::from_utf8(plain)
            .map_err(|_| WireError::validation("decrypted text is not UTF-8"))?;
        Ok(json!({ "decrypted": text }))
    }
}

fn now_ts(conn: &rusqlite::Connection) -> String {
    conn.query_row("SELECT CURRENT_TIMESTAMP", [], |r| r.get(0))
        .unwrap_or_default()
}

// ── G1: the app lock (passcode gate; hash + salt in the settings table) ──

fn applock_is_set(store: &Store) -> CmdResult {
    let conn = store.conn();
    Ok(json!({ "is_set": get_setting(&conn, "applock.token").is_some() }))
}

fn applock_set(store: &Store, args: &Value) -> CmdResult {
    let passcode = args
        .get("passcode")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("passcode is required"))?;
    if passcode.len() < 4 {
        return Err(WireError::validation(
            "passcode must be at least 4 characters",
        ));
    }
    let conn = store.conn();
    let salt = crypto::fresh_v2_salt();
    let key = crypto::derive_entry_key(passcode, Some(&salt)).map_err(WireError::validation)?;
    // A verification token: encrypt a known constant; verify = decrypt.
    let token = crypto::encrypt_entry_token(b"lifelogr-applock", &key);
    set_setting(&conn, "applock.salt", &salt)?;
    set_setting(&conn, "applock.token", &token)?;
    Ok(Value::Null)
}

fn applock_verify(store: &Store, args: &Value) -> CmdResult {
    const MAX_ATTEMPTS: i64 = 5;
    const LOCKOUT_SECONDS: i64 = 30;
    let passcode = args
        .get("passcode")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("passcode is required"))?;
    let conn = store.conn();
    let (Some(salt), Some(token)) = (
        get_setting(&conn, "applock.salt"),
        get_setting(&conn, "applock.token"),
    ) else {
        return Err(WireError::conflict("app lock is not set"));
    };
    // Guess throttling: a short passcode is brute-forceable without a
    // backoff; five failures lock verification out for 30 seconds.
    let attempts: i64 = get_setting(&conn, "applock.attempts")
        .and_then(|a| a.parse().ok())
        .unwrap_or(0);
    let locked_until: i64 = get_setting(&conn, "applock.locked_until")
        .and_then(|a| a.parse().ok())
        .unwrap_or(0);
    let now_epoch = chrono::Utc::now().timestamp();
    if attempts >= MAX_ATTEMPTS && now_epoch < locked_until {
        return Err(WireError::conflict("too many attempts — try again shortly"));
    }
    let _ = set_setting(&conn, "applock.attempts", &(attempts + 1).to_string());
    if attempts + 1 >= MAX_ATTEMPTS {
        let _ = set_setting(
            &conn,
            "applock.locked_until",
            &(now_epoch + LOCKOUT_SECONDS).to_string(),
        );
    }
    let key = crypto::derive_entry_key(passcode, Some(&salt)).map_err(WireError::validation)?;
    let ok = crypto::decrypt_entry_token(&token, &key)
        .map(|plain| plain == b"lifelogr-applock")
        .unwrap_or(false);
    if ok {
        // A success clears the throttle state.
        let _ = conn.execute(
            "DELETE FROM settings WHERE key IN ('applock.attempts', 'applock.locked_until')",
            [],
        );
        Ok(json!({ "verified": true }))
    } else {
        Err(WireError::conflict("incorrect passcode"))
    }
}

// ── F4: the notification plan (the store is the source of truth) ───────────
//
// The shell/SPA consumes this on app start and after event mutations: fire
// `due` immediately (then stamp), re-schedule `upcoming`. The 24h grace +
// stale-stamp rule mirrors the desktop's schedule_event_catchup contract.

/// Events with a notify_at in the next 7 days, plus the catch-up set:
/// notify_at passed, notified_at NULL, within the 24h grace.
fn events_notify_plan(store: &Store) -> CmdResult {
    let conn = store.conn();
    let now = chrono::Local::now().naive_local();
    let horizon = (now + chrono::Duration::days(7))
        .format("%Y-%m-%dT%H:%M:%S")
        .to_string();
    let now_s = now.format("%Y-%m-%dT%H:%M:%S").to_string();
    let grace = (now - chrono::Duration::hours(24))
        .format("%Y-%m-%dT%H:%M:%S")
        .to_string();
    // Events' timestamps are local-naive on both sides (the desktop stores
    // naive local too); every read normalizes the separator so both stored
    // forms compare consistently.
    let read_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<Value> {
        let notify_at: String = r.get(3)?;
        Ok(json!({
            "id": r.get::<_, i64>(0)?,
            "uuid": r.get::<_, Option<String>>(1)?,
            "title": r.get::<_, String>(2)?,
            "notify_at": notify_at.replace(' ', "T"),
        }))
    };
    let mut due = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, uuid, title, notify_at FROM events \
                 WHERE is_deleted = 0 AND notify_at IS NOT NULL AND notified_at IS NULL \
                 AND replace(notify_at, ' ', 'T') < ?1 \
                 AND replace(notify_at, ' ', 'T') >= ?2",
            )
            .map_err(WireError::from)?;
        let rows = stmt
            .query_map(rusqlite::params![now_s, grace], read_row)
            .map_err(WireError::from)?;
        due.extend(rows.filter_map(Result::ok));
    }
    let mut stale = Vec::new();
    {
        // Overdue beyond the grace window and still unnotified: never fired
        // (the app was closed past the reminder's relevance) — the shell
        // stamps these silently instead of alerting on ancient reminders
        // or re-alerting on the next open forever.
        let mut stmt = conn
            .prepare(
                "SELECT id, uuid, title, notify_at FROM events \
                 WHERE is_deleted = 0 AND notify_at IS NOT NULL AND notified_at IS NULL \
                 AND replace(notify_at, ' ', 'T') < ?1",
            )
            .map_err(WireError::from)?;
        let rows = stmt
            .query_map(rusqlite::params![grace], read_row)
            .map_err(WireError::from)?;
        stale.extend(rows.filter_map(Result::ok));
    }
    let mut upcoming = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, uuid, title, notify_at FROM events \
                 WHERE is_deleted = 0 AND notify_at IS NOT NULL \
                 AND replace(notify_at, ' ', 'T') > ?1 \
                 AND replace(notify_at, ' ', 'T') <= ?2 ORDER BY notify_at LIMIT 200",
            )
            .map_err(WireError::from)?;
        let rows = stmt
            .query_map(rusqlite::params![now_s, horizon], read_row)
            .map_err(WireError::from)?;
        upcoming.extend(rows.filter_map(Result::ok));
    }
    Ok(json!({ "due": due, "stale": stale, "upcoming": upcoming }))
}

/// Stamp notified_at so the catch-up set never re-fires.
fn events_notify_stamped(store: &Store, args: &Value) -> CmdResult {
    let ids: Vec<i64> = match args.get("ids") {
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_i64).collect(),
        _ => return Err(WireError::validation("ids must be a list")),
    };
    if ids.is_empty() {
        return Ok(json!({ "stamped": 0 }));
    }
    let conn = store.conn();
    let list = ids
        .iter()
        .map(|i| i.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let n = conn
        .execute(
            &format!(
                "UPDATE events SET notified_at = CURRENT_TIMESTAMP \
                 WHERE id IN ({list}) AND notified_at IS NULL"
            ),
            [],
        )
        .map_err(WireError::from)?;
    Ok(json!({ "stamped": n }))
}

/// G3: wipe this device's local data (the pairing state, the store rows and
/// pulled files). The desktop keeps its copy; re-pair + bootstrap restores.
fn wipe_device_data(store: &Store) -> CmdResult {
    let conn = store.conn();
    let tx = conn.unchecked_transaction().map_err(WireError::from)?;
    for table in [
        "entry_tags",
        "note_tags",
        "note_pages",
        "note_media",
        "note_folders",
        "notes",
        "media",
        "voice_recordings",
        "entry_events",
        "entry_prompts",
        "entry_sentiments",
        "events",
        "tasks",
        "tags",
        "templates",
        "entries",
        "sync_outbox",
        "tombstones",
        "merge_markers",
        "sync_log",
        "media_files",
        "drafts",
    ] {
        tx.execute(&format!("DELETE FROM {table}"), [])
            .map_err(WireError::from)?;
    }
    tx.execute("DELETE FROM sync_state", [])
        .map_err(WireError::from)?;
    // Keep the app lock; drop the pairing + media secret + FTS index.
    for key in [
        "sync.host",
        "sync.port",
        "sync.device_id",
        "sync.secret",
        "sync.device_name",
        "sync.bootstrapped",
        "sync.media_secret",
        "sync.last_result",
    ] {
        tx.execute("DELETE FROM settings WHERE key = ?1", [key])
            .map_err(WireError::from)?;
    }
    tx.execute(
        "INSERT INTO entries_fts(entries_fts) VALUES('delete-all')",
        [],
    )
    .map_err(WireError::from)?;
    tx.execute("INSERT INTO notes_fts(notes_fts) VALUES('delete-all')", [])
        .map_err(WireError::from)?;
    tx.commit().map_err(WireError::from)?;
    Ok(json!({ "wiped": true }))
}
