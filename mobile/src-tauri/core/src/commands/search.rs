//! Global search — the Search tab's palette across entries AND notes
//! (`schemas/search.py` SearchResultEntry: type-discriminated, snippet,
//! rank). Keyword mode mirrors the desktop's keyword layout exactly:
//! entries FTS page first, then the slice of notes that fits the remaining
//! window, each side ranked by bm25; the notes side falls back to LIKE when
//! its FTS yields zero rows (substring queries), exactly as the desktop
//! note search does. ``hybrid`` degrades to this keyword layout until
//! on-device embeddings land (Phase H); ``semantic`` still 501s.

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
    if mode == "semantic" {
        // Desktop: semantic needs embeddings — 501 until Phase H.
        return Err(WireError {
            status: 501,
            detail: "semantic search is not available on-device yet (Phase H)".to_owned(),
        });
    }
    // "keyword" and "hybrid" both run the keyword layout: the SPA's default
    // mode is hybrid, and without on-device embeddings hybrid's fusion has
    // nothing to fuse — the keyword stream IS the honest degradation.

    let fts_query = sanitize_fts_query(&q);
    store.with(|conn| {
        // Entries first, ranked on their own (desktop: entries FTS page).
        let (entry_items, entry_total) = entry_fts_page(conn, &fts_query, &q, limit, offset)?;
        // Then the slice of notes that falls inside the requested window
        // (desktop keyword layout arithmetic).
        let note_offset = (offset - entry_total).max(0);
        let note_limit = (limit - entry_items.len() as i64).max(0);
        let (note_items, note_total) =
            note_search_page(conn, &fts_query, &q, note_limit, note_offset)?;
        let mut items = entry_items;
        items.extend(note_items);
        Ok(json!({
            "items": items,
            "total": entry_total + note_total,
            "offset": offset,
            "limit": limit,
        }))
    })
}

/// Entry side: FTS only, bm25-ranked, SQL-side pagination. (The desktop's
/// entry keyword search has no ILIKE fallback — parity.)
fn entry_fts_page(
    conn: &Connection,
    fts_query: &str,
    raw_q: &str,
    limit: i64,
    offset: i64,
) -> Result<(Vec<Value>, i64), WireError> {
    if fts_query.is_empty() {
        return Ok((Vec::new(), 0));
    }
    let sql = "SELECT e.id, e.entry_date, e.title, e.body, bm25(entries_fts) AS rank \
         FROM entries_fts fts JOIN entries e ON e.id = fts.rowid \
         WHERE entries_fts MATCH ?1 AND e.is_deleted = 0 \
         ORDER BY rank LIMIT ?2 OFFSET ?3";
    let total: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM entries_fts fts JOIN entries e ON e.id = fts.rowid \
             WHERE entries_fts MATCH ?1 AND e.is_deleted = 0",
            [fts_query],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let mut stmt = match conn.prepare(sql) {
        Ok(s) => s,
        Err(_) => return Ok((Vec::new(), total)),
    };
    let rows = stmt
        .query_map(rusqlite::params![fts_query, limit, offset], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, f64>(4)?,
            ))
        })
        .map_err(WireError::from)?;
    let mut out = Vec::new();
    for row in rows {
        let (id, entry_date, title, body, rank) = row.map_err(WireError::from)?;
        out.push(json!({
            "id": id,
            "type": "entry",
            "entry_date": entry_date,
            "folder_id": Value::Null,
            "updated_at": Value::Null,
            "title": title,
            "snippet": snippet_of(&body, raw_q),
            "rank": rank,
            "similarity_score": Value::Null,
        }));
    }
    Ok((out, total))
}

/// Note side: FTS with a zero-hit → LIKE fallback (the desktop notes path:
/// substring queries that FTS can't tokenise still match). Real bm25 ranks
/// on the FTS path, `rank: 0.0` on the fallback (desktop does the same).
fn note_search_page(
    conn: &Connection,
    fts_query: &str,
    raw_q: &str,
    limit: i64,
    offset: i64,
) -> Result<(Vec<Value>, i64), WireError> {
    if limit <= 0 {
        // Still need the total for the count (desktop returns the full
        // note total even when no notes fit this page's window).
        return Ok((Vec::new(), note_total_like_or_fts(conn, fts_query, raw_q)?));
    }
    if !fts_query.is_empty() {
        let count_sql = "SELECT COUNT(*) FROM notes_fts fts JOIN notes n ON n.id = fts.rowid \
             WHERE notes_fts MATCH ?1 AND n.is_deleted = 0";
        let total: i64 = conn
            .query_row(count_sql, [fts_query], |r| r.get(0))
            .unwrap_or(0);
        if total > 0 {
            let sql = "SELECT n.id, n.folder_id, n.updated_at, n.title, n.body, \
                 bm25(notes_fts) AS rank \
                 FROM notes_fts fts JOIN notes n ON n.id = fts.rowid \
                 WHERE notes_fts MATCH ?1 AND n.is_deleted = 0 \
                 ORDER BY rank LIMIT ?2 OFFSET ?3";
            let mut stmt = match conn.prepare(sql) {
                Ok(s) => s,
                Err(_) => return Ok((Vec::new(), total)),
            };
            let rows = stmt
                .query_map(rusqlite::params![fts_query, limit, offset], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, Option<i64>>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, f64>(5)?,
                    ))
                })
                .map_err(WireError::from)?;
            let mut out = Vec::new();
            for row in rows {
                let (id, folder_id, updated_at, title, body, rank) =
                    row.map_err(WireError::from)?;
                out.push(note_json(
                    id, folder_id, updated_at, title, &body, raw_q, rank,
                ));
            }
            return Ok((out, total));
        }
    }
    // LIKE fallback: substring match, recency order (desktop parity).
    let pattern = format!(
        "%{}%",
        raw_q
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let base = "FROM notes n \
         WHERE n.is_deleted = 0 AND n.is_encrypted = 0 \
         AND (n.title LIKE ?1 ESCAPE '\\' OR n.body LIKE ?1 ESCAPE '\\')";
    let total: i64 = conn
        .query_row(&format!("SELECT COUNT(*) {base}"), [&pattern], |r| r.get(0))
        .unwrap_or(0);
    let sql = format!(
        "SELECT n.id, n.folder_id, n.updated_at, n.title, n.body {base} \
         ORDER BY n.updated_at DESC LIMIT ?2 OFFSET ?3"
    );
    let mut stmt = match conn.prepare(&sql) {
        Ok(s) => s,
        Err(_) => return Ok((Vec::new(), total)),
    };
    let rows = stmt
        .query_map(rusqlite::params![pattern, limit, offset], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, String>(4)?,
            ))
        })
        .map_err(WireError::from)?;
    let mut out = Vec::new();
    for row in rows {
        let (id, folder_id, updated_at, title, body) = row.map_err(WireError::from)?;
        out.push(note_json(
            id, folder_id, updated_at, title, &body, raw_q, 0.0,
        ));
    }
    Ok((out, total))
}

/// The total the note side would report (FTS count when FTS matches,
/// otherwise the LIKE count) — used when no notes fit this page's window.
fn note_total_like_or_fts(
    conn: &Connection,
    fts_query: &str,
    raw_q: &str,
) -> Result<i64, WireError> {
    if !fts_query.is_empty() {
        let total: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM notes_fts fts JOIN notes n ON n.id = fts.rowid \
                 WHERE notes_fts MATCH ?1 AND n.is_deleted = 0",
                [fts_query],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if total > 0 {
            return Ok(total);
        }
    }
    let pattern = format!(
        "%{}%",
        raw_q
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    Ok(conn
        .query_row(
            "SELECT COUNT(*) FROM notes n \
             WHERE n.is_deleted = 0 AND n.is_encrypted = 0 \
             AND (n.title LIKE ?1 ESCAPE '\\' OR n.body LIKE ?1 ESCAPE '\\')",
            [&pattern],
            |r| r.get(0),
        )
        .unwrap_or(0))
}

fn note_json(
    id: i64,
    folder_id: Option<i64>,
    updated_at: String,
    title: Option<String>,
    body: &str,
    raw_q: &str,
    rank: f64,
) -> Value {
    json!({
        "id": id,
        "type": "note",
        "entry_date": Value::Null,
        "folder_id": folder_id,
        "updated_at": updated_at,
        "title": title,
        "snippet": snippet_of(body, raw_q),
        "rank": rank,
        "similarity_score": Value::Null,
    })
}

/// ~200-char snippet centred on the first query token hit (case-insensitive)
/// — approximating the desktop FTS `snippet()` window without the markup.
/// Falls back to a leading 200 chars when no token matches.
fn snippet_of(body: &str, raw_q: &str) -> String {
    const MAX: usize = 200;
    if body.chars().count() <= MAX {
        return body.to_owned();
    }
    let lower = body.to_lowercase();
    let hit = raw_q
        .split_whitespace()
        .filter_map(|tok| lower.find(&tok.to_lowercase()))
        .min();
    let chars: Vec<char> = body.chars().collect();
    let start = match hit {
        Some(byte_idx) => {
            let center = lower[..byte_idx].chars().count();
            center.saturating_sub(MAX / 2)
        }
        None => 0,
    };
    let end = (start + MAX).min(chars.len());
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.extend(chars[start..end].iter());
    if end < chars.len() {
        out.push('…');
    }
    out
}
