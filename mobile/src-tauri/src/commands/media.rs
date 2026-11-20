//! Media commands — the `/media` REST surface (uploads arrive as structured
//! bytes from the TS FormData adapter, not multipart).

use tauri::State;

use crate::error::CommandError;
use crate::state::AppState;
use crate::store::media as store;

#[tauri::command]
pub fn media_upload(
    state: State<AppState>,
    entry_id: i64,
    filename: String,
    mime: String,
    bytes: Vec<u8>,
    caption: Option<String>,
) -> Result<store::MediaResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::upload(
        &conn,
        &state.data_dir,
        entry_id,
        &filename,
        &mime,
        &bytes,
        caption.as_deref(),
    )
}

#[tauri::command]
pub fn media_get(state: State<AppState>, id: i64) -> Result<store::MediaResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::get(&conn, id)
}

#[tauri::command]
pub fn media_list_by_entry(
    state: State<AppState>,
    entry_id: i64,
) -> Result<Vec<store::MediaResponse>, CommandError> {
    let conn = state.db.lock().unwrap();
    store::list_by_entry(&conn, entry_id)
}

#[tauri::command]
pub fn media_list_all(
    state: State<AppState>,
    offset: Option<i64>,
    limit: Option<i64>,
    media_type: Option<String>,
) -> Result<store::MediaTimelineResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::list_all(
        &conn,
        offset.unwrap_or(0),
        limit.unwrap_or(50),
        media_type.as_deref(),
    )
}

#[tauri::command]
pub fn media_delete(state: State<AppState>, id: i64) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    store::delete(&conn, &state.data_dir, id)
}

// ── note media ─────────────────────────────────────────────────────────────

#[tauri::command]
pub fn notes_media_upload(
    state: State<AppState>,
    note_id: i64,
    filename: String,
    mime: String,
    bytes: Vec<u8>,
) -> Result<store::NoteMediaResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::note_media_upload(&conn, &state.data_dir, note_id, &filename, &mime, &bytes)
}

#[tauri::command]
pub fn notes_media_list(
    state: State<AppState>,
    note_id: i64,
) -> Result<Vec<store::NoteMediaResponse>, CommandError> {
    let conn = state.db.lock().unwrap();
    store::note_media_list(&conn, note_id)
}

// ── recordings ─────────────────────────────────────────────────────────────

#[tauri::command]
pub fn recordings_upload(
    state: State<AppState>,
    entry_id: i64,
    bytes: Vec<u8>,
    duration_seconds: f64,
    audio_format: String,
) -> Result<store::VoiceRecordingResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::recording_upload(
        &conn,
        &state.data_dir,
        entry_id,
        &bytes,
        duration_seconds,
        &audio_format,
    )
}

#[tauri::command]
pub fn recordings_list_by_entry(
    state: State<AppState>,
    entry_id: i64,
) -> Result<Vec<store::VoiceRecordingResponse>, CommandError> {
    let conn = state.db.lock().unwrap();
    store::recordings_list_by_entry(&conn, entry_id)
}

#[tauri::command]
pub fn recordings_delete(state: State<AppState>, id: i64) -> Result<(), CommandError> {
    // Recordings delete via their media row (desktop invariant: recording
    // points at a Media row; removing media removes both).
    let conn = state.db.lock().unwrap();
    let media_id: Option<i64> = conn
        .query_row(
            "SELECT media_id FROM voice_recordings WHERE id = ?1",
            [id],
            |r| r.get(0),
        )
        .ok();
    match media_id {
        Some(mid) => store::delete(&conn, &state.data_dir, mid),
        None => Err(CommandError::not_found("recording")),
    }
}
