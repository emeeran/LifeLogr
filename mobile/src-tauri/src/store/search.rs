//! Global search across entries + notes (FTS5) and reminders (LIKE) — mobile
//! counterpart of `SearchService` keyword mode. Rank is raw bm25 (lower =
//! better), matching the desktop contract the SearchPalette expects.

use rusqlite::{params, Connection};

use super::fts;
use super::types::ts_to_iso;
use crate::error::CommandError;

#[derive(Debug, Clone, serde::Serialize)]
pub struct SearchResultEntry {
    #[serde(rename = "type")]
    pub kind: String, // entry | note | reminder
    pub id: i64,
    pub entry_date: Option<String>,
    pub folder_id: Option<i64>,
    pub updated_at: Option<String>,
    pub title: Option<String>,
    pub snippet: String,
    pub rank: f64,
}

#[derive(Debug, serde::Serialize)]
pub struct GlobalSearchResponse {
    pub items: Vec<SearchResultEntry>,
    pub total: i64,
    pub offset: i64,
    pub limit: i64,
}

pub fn global_search(
    conn: &Connection,
    query: &str,
    offset: i64,
    limit: i64,
) -> Result<GlobalSearchResponse, CommandError> {
    let fts_query = fts::sanitize_fts_query(query);
    let mut items = Vec::new();

    if !fts_query.is_empty() {
        // Entries — live plaintext rows only (FTS index contract).
        let mut stmt = conn.prepare(
            "SELECT e.id, e.entry_date, e.title,
                    snippet(entries_fts, 1, '<mark>', '</mark>', '...', 20),
                    bm25(entries_fts)
             FROM entries_fts
             JOIN entries e ON e.id = entries_fts.rowid
             WHERE entries_fts MATCH ?1 AND e.is_deleted = 0 AND e.is_encrypted = 0
             ORDER BY bm25(entries_fts)",
        )?;
        let rows = stmt.query_map(params![fts_query], |r| {
            Ok(SearchResultEntry {
                kind: "entry".into(),
                id: r.get(0)?,
                entry_date: r.get(1)?,
                folder_id: None,
                updated_at: None,
                title: r.get(2)?,
                snippet: r.get(3)?,
                rank: r.get(4)?,
            })
        })?;
        for row in rows {
            items.push(row?);
        }

        // Notes.
        let mut stmt = conn.prepare(
            "SELECT n.id, n.folder_id, n.updated_at, n.title,
                    snippet(notes_fts, 1, '<mark>', '</mark>', '...', 20),
                    bm25(notes_fts)
             FROM notes_fts
             JOIN notes n ON n.id = notes_fts.rowid
             WHERE notes_fts MATCH ?1 AND n.is_deleted = 0 AND n.is_encrypted = 0
             ORDER BY bm25(notes_fts)",
        )?;
        let rows = stmt.query_map(params![fts_query], |r| {
            Ok(SearchResultEntry {
                kind: "note".into(),
                id: r.get(0)?,
                entry_date: None,
                folder_id: r.get(1)?,
                updated_at: r.get::<_, String>(2).ok().map(|s| ts_to_iso(&s)),
                title: r.get(3)?,
                snippet: r.get(4)?,
                rank: r.get(5)?,
            })
        })?;
        for row in rows {
            items.push(row?);
        }
    }

    // Reminders — keyword LIKE (recurring, so no date; desktop parity).
    let pattern = format!("%{}%", query.trim());
    let mut stmt = conn.prepare(
        "SELECT id, title, message FROM reminders
         WHERE is_active = 1 AND (title LIKE ?1 OR message LIKE ?1)
         ORDER BY title",
    )?;
    let rows = stmt.query_map(params![pattern], |r| {
        let title: String = r.get(1)?;
        let message: Option<String> = r.get(2)?;
        let snippet = message.unwrap_or_else(|| title.clone());
        Ok(SearchResultEntry {
            kind: "reminder".into(),
            id: r.get(0)?,
            entry_date: None,
            folder_id: None,
            updated_at: None,
            title: Some(title),
            snippet,
            rank: 0.0,
        })
    })?;
    for row in rows {
        items.push(row?);
    }

    let total = items.len() as i64;
    let page = items
        .into_iter()
        .skip(offset.max(0) as usize)
        .take(limit.max(0) as usize)
        .collect();
    Ok(GlobalSearchResponse {
        items: page,
        total,
        offset,
        limit,
    })
}
