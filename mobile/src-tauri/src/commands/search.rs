//! Search command — the `/search` REST surface (keyword mode; semantic stays
//! desktop-only until on-device embeddings, PRD FR-13 P2).

use tauri::State;

use crate::error::CommandError;
use crate::state::AppState;
use crate::store::search as store;

#[tauri::command]
pub fn search_all(
    state: State<AppState>,
    q: String,
    offset: Option<i64>,
    limit: Option<i64>,
    mode: Option<String>,
) -> Result<store::GlobalSearchResponse, CommandError> {
    // Semantic/hybrid need on-device embeddings (P2, PRD FR-13). The palette
    // defaults to hybrid, so degrade to keyword instead of erroring on the
    // default flow — results are keyword-ranked, similarity_score stays null.
    let _ = mode;
    let conn = state.db.lock().unwrap();
    store::global_search(&conn, &q, offset.unwrap_or(0), limit.unwrap_or(30))
}
