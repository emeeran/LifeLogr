//! Sync commands — pairing + run + status (the TS Sync panel drives these).
//!
//! Runs on a worker thread (HTTP + crypto are blocking); Tauri spawns each
//! command call on the async runtime, so we keep the mutex acquisition short
//! and never hold it across I/O (engine takes &AppState but locks per op).

use serde::Serialize;
use tauri::State;

use crate::error::CommandError;
use crate::state::AppState;
use crate::sync::engine;

#[derive(Serialize)]
pub struct SyncStatus {
    pub paired: bool,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub last_result: Option<String>,
}

#[tauri::command]
pub fn sync_status(state: State<AppState>) -> SyncStatus {
    let conn = state.db.lock().unwrap();
    let get = |k: &str| -> Option<String> {
        conn.query_row("SELECT value FROM settings WHERE key = ?1", [k], |r| r.get(0))
            .ok()
    };
    SyncStatus {
        paired: get("sync_device_id").is_some(),
        host: get("sync_host"),
        port: get("sync_port").and_then(|p| p.parse().ok()),
        last_result: get("sync_last_result"),
    }
}

#[tauri::command]
pub fn sync_pair(
    state: State<AppState>,
    host: String,
    port: u16,
    code: String,
    device_name: String,
) -> Result<i64, CommandError> {
    engine::pair(&state, &host, port, &code, &device_name)
}

#[tauri::command]
pub fn sync_run_now(state: State<AppState>) -> Result<engine::SyncRunResult, CommandError> {
    let result = engine::run(&state);
    let summary = match &result {
        Ok(r) => format!(
            "pulled {} pushed {} tombstones {}",
            r.pulled, r.pushed, r.tombstones
        ),
        Err(e) => format!("failed: {e}"),
    };
    {
        let conn = state.db.lock().unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('sync_last_result', ?1)
             ON CONFLICT(key) DO UPDATE SET value = ?1",
            [&summary],
        )
        .ok();
    }
    result
}

#[tauri::command]
pub fn sync_unpair(state: State<AppState>) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "DELETE FROM settings WHERE key LIKE 'sync_%' AND key != 'sync_last_result'",
        [],
    )
    .map_err(CommandError::from)?;
    Ok(())
}
