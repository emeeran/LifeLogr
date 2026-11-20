//! Tag commands — the `/tags` REST surface.

use tauri::State;

use crate::error::CommandError;
use crate::state::AppState;
use crate::store::tags as store;
use crate::store::types::*;

#[tauri::command]
pub fn tags_list(state: State<AppState>) -> Result<Vec<TagResponse>, CommandError> {
    let conn = state.db.lock().unwrap();
    store::list(&conn)
}

#[tauri::command]
pub fn tags_create(state: State<AppState>, payload: TagCreate) -> Result<TagBrief, CommandError> {
    let conn = state.db.lock().unwrap();
    let id = store::create(&conn, &payload)?;
    // Desktop returns the created TagResponse; fetch it fresh.
    let tags = store::list(&conn)?;
    tags.iter()
        .find(|t| t.id == id)
        .map(|t| TagBrief {
            id: t.id,
            name: t.name.clone(),
            is_tracker: t.is_tracker,
            tracking_value: None,
        })
        .ok_or_else(|| CommandError::Store("tag vanished after create".into()))
}

#[tauri::command]
pub fn tags_update(state: State<AppState>, id: i64, payload: TagUpdate) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    store::update(&conn, id, &payload)
}

#[tauri::command]
pub fn tags_delete(state: State<AppState>, id: i64) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    store::delete(&conn, id)
}
