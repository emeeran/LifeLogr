//! System commands — version, integrity, FTS availability. The desktop's
//! `/system/*` surface mostly concerns the sidecar lifecycle, which doesn't
//! exist on mobile; only what Settings renders offline lives here.

use serde::Serialize;
use tauri::State;

use crate::error::CommandError;
use crate::state::AppState;
use crate::store::schema;

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Serialize)]
pub struct IntegrityResponse {
    pub ok: bool,
    pub detail: String,
    pub fts5: bool,
    pub version: String,
}

#[tauri::command]
pub fn app_version() -> String {
    APP_VERSION.to_string()
}

#[tauri::command]
pub fn system_integrity(state: State<AppState>) -> Result<IntegrityResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    let quick: String = conn
        .query_row("PRAGMA quick_check", [], |r| r.get(0))
        .map_err(CommandError::from)?;
    let fts5 = schema::fts5_available(&conn).unwrap_or(false);
    Ok(IntegrityResponse {
        ok: quick == "ok" && fts5,
        detail: quick,
        fts5,
        version: APP_VERSION.to_string(),
    })
}
