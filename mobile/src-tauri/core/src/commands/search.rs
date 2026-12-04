//! Global search — the Search tab's palette across entries AND notes
//! (`schemas/search.py` SearchResultEntry: type-discriminated, snippet,
//! rank; keyword mode — semantic is a Phase H concern and 501s here).

use rusqlite::Connection;
use serde_json::{json, Value};

use super::arg_str;
use crate::error::{CmdResult, WireError};
use crate::util::sanitize_fts_query;
use crate::Store;

pub fn search_all(store: &Store, args: &Value) -> CmdResult {
    let q = arg_str(args, "q")?;
    if q.trim().is_empty() {
        return Err(WireError::validation("q must not be empty"));
    }
    let offset = args.get("offset").and_then(Value::as_i64).unwrap_or(0);
    let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(30);
    if offset < 0 || !(1..=100).contains(&limit) {
        return Err(WireError::validation(
            "offset must be >= 0 and limit between 1 and 100",
        ));
    }
    let mode = args
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("keyword");
    if mode != "keyword" {
        // Desktop: semantic/hybrid need embeddings — 501 until Phase H.
        return Err(WireError {
            status: 501,
            detail: "semantic search is not available on-device yet (Phase H)".to_owned(),
        });
    }

    let fts_query = sanitize_fts_query(&q);
    store.with(|conn| {
        let items = fts_union(conn, &fts_query, &q, limit, offset)?;
        let total: i64 = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM entries_fts fts JOIN entries e ON e.id = fts.rowid \
                 WHERE entries_fts MATCH ?1 AND e.is_deleted = 0) \
                 + (SELECT COUNT(*) FROM notes_fts fts JOIN notes n ON n.id = fts.rowid \
                 WHERE notes_fts MATCH ?1 AND n.is_deleted = 0)",
                [&fts_query],
                |r| r.get(0),
            )
            .unwrap_or(0);
        Ok(json!({ "items": items, "total": total, "offset": offset, "limit": limit }))
    })
}

fn snippet_of(body: &str) -> String {
    match body.char_indices().nth(200) {
        Some((i, _)) => body[..i].to_owned(),
        None => body.to_owned(),
    }
}

/// Union of entry + note FTS hits, entries first (desktop ordering:
/// entries then notes, each bm25-ranked) — zero-hit FTS falls back to LIKE
/// per side, mirroring both desktop search services.
fn fts_union(
    conn: &Connection,
    fts_query: &str,
    raw_q: &str,
    limit: i64,
    offset: i64,
) -> Result<Vec<Value>, WireError> {
    let mut items: Vec<Value> = Vec::new();

    let entry_sql = "SELECT e.id, e.entry_date, e.title, e.body \
         FROM entries_fts fts JOIN entries e ON e.id = fts.rowid \
         WHERE entries_fts MATCH ?1 AND e.is_deleted = 0 \
         ORDER BY bm25(entries_fts)";
    let note_sql = "SELECT n.id, n.folder_id, n.title, n.body \
         FROM notes_fts fts JOIN notes n ON n.id = fts.rowid \
         WHERE notes_fts MATCH ?1 AND n.is_deleted = 0 \
         ORDER BY bm25(notes_fts)";
    let entry_items = collect_entries(conn, entry_sql, fts_query)?;
    let note_items = collect_notes(conn, note_sql, fts_query)?;

    if entry_items.is_empty() && note_items.is_empty() {
        // LIKE fallback on both sides (substring queries).
        let pattern = format!(
            "%{}%",
            raw_q
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        let like_entries = "SELECT e.id, e.entry_date, e.title, e.body FROM entries e \
             WHERE e.is_deleted = 0 AND e.is_encrypted = 0 \
             AND (e.title LIKE ?1 ESCAPE '\\' OR e.body LIKE ?1 ESCAPE '\\') \
             ORDER BY e.updated_at DESC";
        let like_notes = "SELECT n.id, n.folder_id, n.title, n.body FROM notes n \
             WHERE n.is_deleted = 0 AND n.is_encrypted = 0 \
             AND (n.title LIKE ?1 ESCAPE '\\' OR n.body LIKE ?1 ESCAPE '\\') \
             ORDER BY n.updated_at DESC";
        items.extend(collect_entries(conn, like_entries, &pattern)?);
        items.extend(collect_notes(conn, like_notes, &pattern)?);
    } else {
        items.extend(entry_items);
        items.extend(note_items);
    }
    let start = (offset as usize).min(items.len());
    let end = (start + limit as usize).min(items.len());
    Ok(items[start..end].to_vec())
}

fn collect_entries(conn: &Connection, sql: &str, param: &str) -> Result<Vec<Value>, WireError> {
    let mut stmt = match conn.prepare(sql) {
        Ok(s) => s,
        Err(_) => return Ok(Vec::new()),
    };
    let rows = stmt
        .query_map([param], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .map_err(WireError::from)?;
    let mut out = Vec::new();
    for row in rows {
        let (id, entry_date, title, body) = row.map_err(WireError::from)?;
        out.push(json!({
            "id": id,
            "type": "entry",
            "entry_date": entry_date,
            "folder_id": Value::Null,
            "updated_at": Value::Null,
            "title": title,
            "snippet": snippet_of(&body),
            "rank": 0.0,
            "similarity_score": Value::Null,
        }));
    }
    Ok(out)
}

fn collect_notes(conn: &Connection, sql: &str, param: &str) -> Result<Vec<Value>, WireError> {
    let mut stmt = match conn.prepare(sql) {
        Ok(s) => s,
        Err(_) => return Ok(Vec::new()),
    };
    let rows = stmt
        .query_map([param], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .map_err(WireError::from)?;
    let mut out = Vec::new();
    for row in rows {
        let (id, folder_id, title, body) = row.map_err(WireError::from)?;
        out.push(json!({
            "id": id,
            "type": "note",
            "entry_date": Value::Null,
            "folder_id": folder_id,
            "updated_at": Value::Null,
            "title": title,
            "snippet": snippet_of(&body),
            "rank": 0.0,
            "similarity_score": Value::Null,
        }));
    }
    Ok(out)
}
