//! Draft commands — write-through capture storage (FR-31).

use tauri::State;

use crate::error::CommandError;
use crate::state::AppState;
use crate::store::drafts as store;
use crate::store::types::*;

#[tauri::command]
pub fn drafts_get(state: State<AppState>) -> Result<Option<DraftResponse>, CommandError> {
    let conn = state.db.lock().unwrap();
    store::get(&conn)
}

#[tauri::command]
pub fn drafts_save(
    state: State<AppState>,
    title: Option<String>,
    body: String,
) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    store::save(&conn, title.as_deref(), &body)
}

#[tauri::command]
pub fn drafts_clear(state: State<AppState>) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    store::clear(&conn)
}
