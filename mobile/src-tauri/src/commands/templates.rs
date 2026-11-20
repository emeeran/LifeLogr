//! Template commands — the `/templates` REST surface.

use tauri::State;

use crate::error::CommandError;
use crate::state::AppState;
use crate::store::templates as store;

#[tauri::command]
pub fn templates_list(
    state: State<AppState>,
) -> Result<Vec<store::TemplateResponse>, CommandError> {
    let conn = state.db.lock().unwrap();
    store::list(&conn)
}

#[tauri::command]
pub fn templates_create(
    state: State<AppState>,
    payload: serde_json::Value,
) -> Result<store::TemplateResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    let name = payload
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| CommandError::invalid("name is required"))?;
    let body = payload
        .get("body")
        .and_then(|v| v.as_str())
        .ok_or_else(|| CommandError::invalid("body is required"))?;
    store::create(&conn, name, body)
}
