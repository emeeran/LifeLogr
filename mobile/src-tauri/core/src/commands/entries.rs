//! Entry commands — JSON shapes mirror the desktop's FastAPI responses
//! (`schemas/entry.py`: `EntryResponse`, `EntryListItem`,
//! `TrashItemResponse`, `CalendarEntryResponse`, `EntryListResponse`,
//! `TrashListResponse`, `JournalStatsResponse`) so the SPA's stores render
//! them unchanged. Semantics ported from `services/entry_service.py`:
//! PATCH null-vs-absent, soft-delete trash, snippet projection, FTS5 search
//! with the sanitize helper, merge, streak/weekly stats.

use rusqlite::Connection;
use serde_json::{json, Value};

use super::{arg_i64, arg_opt_i64, arg_payload, arg_str};
use crate::error::{CmdResult, WireError};
use crate::sync::push::enqueue_outbox;
use crate::util::{self, format_date, parse_date, week_start};
use crate::Store;

const BODY_MAX_CHARS: usize = 1_000_000;
const TITLE_MAX_CHARS: usize = 255;
const MOOD_MAX_CHARS: usize = 50;

// ── Row → response JSON ─────────────────────────────────────────────────────

struct EntryRow {
    id: i64,
    entry_date: String,
    title: Option<String>,
    summary: Option<String>,
    mood: Option<String>,
    is_deleted: bool,
    is_encrypted: bool,
    latitude: Option<f64>,
    longitude: Option<f64>,
    location_name: Option<String>,
    template_id: Option<i64>,
    created_at: String,
    updated_at: String,
}

const ENTRY_COLS: &str = "id, entry_date, title, summary, mood, is_deleted, is_encrypted, \
     latitude, longitude, location_name, template_id, created_at, updated_at";

fn read_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<EntryRow> {
    Ok(EntryRow {
        id: row.get(0)?,
        entry_date: row.get(1)?,
        title: row.get(2)?,
        summary: row.get(3)?,
        mood: row.get(4)?,
        is_deleted: row.get(5)?,
        is_encrypted: row.get(6)?,
        latitude: row.get(7)?,
        longitude: row.get(8)?,
        location_name: row.get(9)?,
        template_id: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

/// EntryResponse — full body, full TagBrief (is_tracker + tracking_value),
/// events, media_count, has_recording.
fn entry_json_full(conn: &Connection, row: &EntryRow, body: &str) -> Value {
    json!({
        "id": row.id,
        "entry_date": row.entry_date,
        "title": row.title,
        "body": body,
        "summary": row.summary,
        "mood": row.mood,
        "is_deleted": row.is_deleted,
        "is_encrypted": row.is_encrypted,
        "tags": tags_json(conn, row.id, true),
        "events": events_json(conn, row.id),
        "media_count": media_count(conn, row.id),
        "has_recording": has_recording(conn, row.id),
        "latitude": row.latitude,
        "longitude": row.longitude,
        "location_name": row.location_name,
        "template_id": row.template_id,
        "created_at": util::iso_ts(&row.created_at),
        "updated_at": util::iso_ts(&row.updated_at),
    })
}

/// EntryListItem — server-side ~300-char snippet (empty for encrypted rows).
fn entry_json_list(conn: &Connection, row: &EntryRow, body: &str) -> Value {
    let snippet = if row.is_encrypted {
        ""
    } else {
        snippet(body, 300)
    };
    json!({
        "id": row.id,
        "entry_date": row.entry_date,
        "title": row.title,
        "body_snippet": snippet,
        "summary": row.summary,
        "mood": row.mood,
        "is_deleted": row.is_deleted,
        "is_encrypted": row.is_encrypted,
        "tags": tags_json(conn, row.id, false),
        "media_count": media_count(conn, row.id),
        "has_recording": has_recording(conn, row.id),
        "latitude": row.latitude,
        "longitude": row.longitude,
        "location_name": row.location_name,
        "template_id": row.template_id,
        "created_at": util::iso_ts(&row.created_at),
        "updated_at": util::iso_ts(&row.updated_at),
    })
}

/// CalendarEntryResponse — the lightweight grid projection.
fn entry_json_calendar(conn: &Connection, row: &EntryRow, word_count: i64) -> Value {
    json!({
        "id": row.id,
        "entry_date": row.entry_date,
        "title": row.title,
        "mood": row.mood,
        "is_encrypted": row.is_encrypted,
        "word_count": word_count,
        "tags": tags_json(conn, row.id, false),
    })
}

fn tags_json(conn: &Connection, entry_id: i64, full: bool) -> Vec<Value> {
    // et.rowid = association insertion order, matching how the desktop's
    // selectin load surfaces them.
    let mut stmt = match conn.prepare(
        "SELECT t.id, t.name, t.is_tracker, et.tracking_value \
         FROM entry_tags et JOIN tags t ON t.id = et.tag_id \
         WHERE et.entry_id = ?1 ORDER BY et.rowid",
    ) {
        Ok(stmt) => stmt,
        Err(_) => return Vec::new(),
    };
    let rows = stmt
        .query_map([entry_id], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "name": row.get::<_, String>(1)?,
                "is_tracker": row.get::<_, bool>(2)?,
                "tracking_value": if full { row.get::<_, Option<String>>(3)? } else { None },
            }))
        })
        .map(|rows| rows.filter_map(Result::ok).collect())
        .unwrap_or_default();
    rows
}

fn events_json(conn: &Connection, entry_id: i64) -> Vec<Value> {
    let mut stmt = match conn.prepare(
        "SELECT id, kind, content, label FROM entry_events WHERE entry_id = ?1 ORDER BY rowid",
    ) {
        Ok(stmt) => stmt,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([entry_id], |row| {
        Ok(json!({
            "id": row.get::<_, i64>(0)?,
            "kind": row.get::<_, String>(1)?,
            "content": row.get::<_, String>(2)?,
            "label": row.get::<_, Option<String>>(3)?,
        }))
    })
    .map(|rows| rows.filter_map(Result::ok).collect())
    .unwrap_or_default()
}

/// Char-safe truncation — the desktop's `substr(body, 1, 300)` counts
/// characters, so a multi-byte boundary must not split one.
fn snippet(body: &str, max_chars: usize) -> &str {
    match body.char_indices().nth(max_chars) {
        Some((i, _)) => &body[..i],
        None => body,
    }
}

fn media_count(conn: &Connection, entry_id: i64) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM media WHERE entry_id = ?1",
        [entry_id],
        |r| r.get(0),
    )
    .unwrap_or(0)
}

fn has_recording(conn: &Connection, entry_id: i64) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM voice_recordings WHERE entry_id = ?1)",
        [entry_id],
        |r| r.get(0),
    )
    .unwrap_or(false)
}

/// Fetch a live (non-deleted) entry + body — `get_entry_or_raise` parity.
fn get_entry_row(conn: &Connection, id: i64) -> Result<Option<(EntryRow, String)>, WireError> {
    conn.query_row(
        &format!("SELECT {ENTRY_COLS}, body FROM entries WHERE id = ?1 AND is_deleted = 0"),
        [id],
        |row| {
            let entry = read_entry(row)?;
            Ok((entry, row.get::<_, String>(13)?))
        },
    )
    .map(Some)
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        other => Err(WireError::from(other)),
    })
}

// ── Commands ────────────────────────────────────────────────────────────────

pub fn list(store: &Store, args: &Value) -> CmdResult {
    let offset = arg_i64(args, "offset")?;
    let limit = arg_i64(args, "limit")?;
    if offset < 0 {
        return Err(WireError::validation("offset must be >= 0"));
    }
    if !(1..=100).contains(&limit) {
        return Err(WireError::validation("limit must be between 1 and 100"));
    }
    // The SPA sends tag_ids as the desktop does — a comma-separated string.
    let tag_ids: Option<Vec<i64>> = match args.get("tagIds") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            let ids: Option<Vec<i64>> = s
                .split(',')
                .filter(|t| !t.trim().is_empty())
                .map(|t| t.trim().parse().ok())
                .collect();
            let ids = ids.ok_or_else(|| {
                WireError::validation("tag_ids must be a comma-separated integer list")
            })?;
            Some(ids)
        }
        Some(_) => return Err(WireError::validation("tag_ids must be a string or null")),
    };
    let year = arg_opt_i64(args, "year")?;
    let month = arg_opt_i64(args, "month")?;
    let template_id = arg_opt_i64(args, "templateId")?;
    if let (Some(y), Some(m)) = (year, month) {
        validate_year_month(y, m)?;
    }

    store.with(|conn| {
        // Filters mirror _apply_filters: sargable ranges when year is known,
        // strftime only for the rare any-year month query; tag filter via
        // IN (subquery) so multi-tag entries appear once.
        let mut where_sql = String::from("e.is_deleted = 0");
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if let Some(tags) = &tag_ids {
            if !tags.is_empty() {
                let placeholders = vec!["?"; tags.len()].join(",");
                where_sql.push_str(&format!(
                    " AND e.id IN (SELECT entry_id FROM entry_tags WHERE tag_id IN ({placeholders}))"
                ));
                for t in tags {
                    params.push(Box::new(*t));
                }
            }
        }
        if let Some(y) = year {
            let start = if let Some(m) = month {
                format!("{y:04}-{m:02}-01")
            } else {
                format!("{y:04}-01-01")
            };
            let end = if let Some(m) = month {
                month_end(y, m)
            } else {
                format!("{:04}-01-01", y + 1)
            };
            where_sql.push_str(" AND e.entry_date >= ? AND e.entry_date < ?");
            params.push(Box::new(start));
            params.push(Box::new(end));
        } else if let Some(m) = month {
            where_sql.push_str(" AND strftime('%m', e.entry_date) = ?");
            params.push(Box::new(format!("{m:02}")));
        }
        if let Some(tid) = template_id {
            where_sql.push_str(" AND e.template_id = ?");
            params.push(Box::new(tid));
        }

        let params_ref: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
        let total: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM entries e WHERE {where_sql}"),
                params_ref.as_slice(),
                |r| r.get(0),
            )
            .map_err(WireError::from)?;

        let items = select_list_items(
            conn,
            &format!(
                "SELECT e.id, e.entry_date, e.title, e.summary, e.mood, e.is_deleted, \
                 e.is_encrypted, e.latitude, e.longitude, e.location_name, e.template_id, \
                 e.created_at, e.updated_at, e.body FROM entries e WHERE {where_sql} \
                 ORDER BY e.entry_date DESC, e.id DESC LIMIT {limit} OFFSET {offset}"
            ),
            params_ref.as_slice(),
        )?;
        Ok(json!({ "items": items, "total": total, "offset": offset, "limit": limit }))
    })
}

/// Shared projection for list/search: run the query, build EntryListItems.
fn select_list_items(
    conn: &Connection,
    sql: &str,
    params: &[&dyn rusqlite::ToSql],
) -> Result<Vec<Value>, WireError> {
    let mut stmt = conn.prepare(sql).map_err(WireError::from)?;
    let rows = stmt
        .query_map(params, |row| {
            let entry = read_entry(row)?;
            let body: String = row.get(13)?;
            Ok((entry, body))
        })
        .map_err(WireError::from)?;
    let mut items = Vec::new();
    for row in rows {
        let (entry, body) = row.map_err(WireError::from)?;
        items.push(entry_json_list(conn, &entry, &body));
    }
    Ok(items)
}

pub fn get(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    store.with(|conn| match get_entry_row(conn, id)? {
        None => Err(WireError::not_found("Entry not found")),
        Some((row, body)) => Ok(entry_json_full(conn, &row, &body)),
    })
}

pub fn create(store: &Store, args: &Value) -> CmdResult {
    let payload = arg_payload(args)?;
    let entry_date = payload
        .get("entry_date")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("entry_date is required (YYYY-MM-DD)"))?;
    let day = parse_date(entry_date)
        .ok_or_else(|| WireError::validation("entry_date must be a valid YYYY-MM-DD date"))?;
    // Store the canonical zero-padded form: unpadded components would break
    // the fixed-width string ordering the calendar range queries rely on.
    let entry_date = util::format_date(day);
    let title = opt_string(payload.get("title"), "title", TITLE_MAX_CHARS)?;
    let body = match payload.get("body") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => {
            if s.chars().count() > BODY_MAX_CHARS {
                return Err(WireError::validation("body exceeds 1,000,000 characters"));
            }
            s.clone()
        }
        Some(_) => return Err(WireError::validation("body must be a string")),
    };
    let mood = opt_string(payload.get("mood"), "mood", MOOD_MAX_CHARS)?;
    let (latitude, longitude) = opt_coords(payload)?;
    let template_id = opt_id(payload.get("template_id"), "template_id")?;
    let tag_ids: Vec<i64> = match payload.get("tag_ids") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(a)) => a
            .iter()
            .map(|v| {
                v.as_i64()
                    .ok_or_else(|| WireError::validation("tag_ids must be integers"))
            })
            .collect::<Result<_, _>>()?,
        Some(_) => return Err(WireError::validation("tag_ids must be a list")),
    };

    // The transaction needs &mut Connection, so these commands manage the
    // store guard directly instead of `store.with` (which would re-lock);
    // the read-only borrows are scoped so the guard can go mutable.
    let mut guard = store.conn();
    {
        let conn: &Connection = &guard;
        if let Some(tid) = template_id {
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM templates WHERE id = ?1)",
                    [tid],
                    |r| r.get(0),
                )
                .map_err(WireError::from)?;
            if !exists {
                return Err(WireError::not_found(format!("Template {tid} not found")));
            }
        }
        for tid in &tag_ids {
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM tags WHERE id = ?1)",
                    [tid],
                    |r| r.get(0),
                )
                .map_err(WireError::from)?;
            if !exists {
                return Err(WireError::not_found(format!("Tag {tid} not found")));
            }
        }
    }
    let tx = guard.transaction().map_err(WireError::from)?;
    tx.execute(
        "INSERT INTO entries (uuid, entry_date, title, body, mood, latitude, longitude, \
         template_id, word_count) \
         VALUES (lower(hex(randomblob(16))), ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        rusqlite::params![
            entry_date,
            title,
            body,
            mood,
            latitude,
            longitude,
            template_id,
            util::word_count(Some(&body))
        ],
    )
    .map_err(WireError::from)?;
    let id = tx.last_insert_rowid();
    // Duplicate ids in the payload are collapsed (the junction PK would
    // reject a repeat).
    let mut unique_tag_ids = tag_ids;
    unique_tag_ids.sort_unstable();
    unique_tag_ids.dedup();
    for tid in unique_tag_ids {
        tx.execute(
            "INSERT INTO entry_tags (entry_id, tag_id, uuid) VALUES (?1, ?2, lower(hex(randomblob(16))))",
            rusqlite::params![id, tid],
        )
        .map_err(WireError::from)?;
    }
    // Sync outbox (C5): a create rides the next drain as op=create with the
    // pushable field set (the union the desktop's push create path accepts).
    enqueue_outbox(
        &tx,
        "entries",
        id,
        "create",
        "",
        None,
        &serde_json::json!({
            "entry_date": entry_date, "title": title, "body": body, "mood": mood,
        }),
    )?;
    tx.commit().map_err(WireError::from)?;
    {
        let conn: &Connection = &guard;
        match get_entry_row(conn, id)? {
            None => Err(WireError::internal("created entry not readable")),
            Some((row, body)) => Ok(entry_json_full(conn, &row, &body)),
        }
    }
}

pub fn update(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let payload = arg_payload(args)?;

    // PATCH semantics (AGENTS.md): an omitted field is left untouched; an
    // explicit null clears a nullable field. `payload.get(k)` distinguishes
    // absent / null / value natively.
    let title = patch_opt_string(payload.get("title"), "title", TITLE_MAX_CHARS)?;
    let mood = patch_opt_string(payload.get("mood"), "mood", MOOD_MAX_CHARS)?;
    let body = match payload.get("body") {
        None => None,
        Some(Value::Null) => {
            return Err(WireError::validation(
                "body cannot be null (use an empty string)",
            ))
        }
        Some(Value::String(s)) => {
            if s.chars().count() > BODY_MAX_CHARS {
                return Err(WireError::validation("body exceeds 1,000,000 characters"));
            }
            Some(s.clone())
        }
        Some(_) => return Err(WireError::validation("body must be a string")),
    };
    // Moving the entry to another day (the editor's date picker). Absent or
    // null keeps the date — the column is NOT NULL (desktop EntryUpdate).
    let entry_date =
        match payload.get("entry_date") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => Some(util::format_date(parse_date(s).ok_or_else(|| {
                WireError::validation("entry_date must be a valid YYYY-MM-DD date")
            })?)),
            Some(_) => return Err(WireError::validation("entry_date must be a string")),
        };
    let latitude = patch_opt_coord(payload.get("latitude"), "latitude", -90.0, 90.0)?;
    let longitude = patch_opt_coord(payload.get("longitude"), "longitude", -180.0, 180.0)?;
    let tag_ids = match payload.get("tag_ids") {
        None => None, // null keeps existing (EntryUpdate.tag_ids doc)
        Some(Value::Null) => None,
        Some(Value::Array(a)) => Some(
            a.iter()
                .map(|v| {
                    v.as_i64()
                        .ok_or_else(|| WireError::validation("tag_ids must be integers"))
                })
                .collect::<Result<Vec<i64>, _>>()?,
        ),
        Some(_) => return Err(WireError::validation("tag_ids must be a list or null")),
    };

    let mut guard = store.conn();
    {
        let conn: &Connection = &guard;
        if get_entry_row(conn, id)?.is_none() {
            return Err(WireError::not_found("Entry not found"));
        }
        if let Some(tags) = &tag_ids {
            for tid in tags {
                let exists: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM tags WHERE id = ?1)",
                        [tid],
                        |r| r.get(0),
                    )
                    .map_err(WireError::from)?;
                if !exists {
                    return Err(WireError::not_found(format!("Tag {tid} not found")));
                }
            }
        }
    }
    // base_updated_at: the pre-edit timestamp the desktop's conflict check
    // compares against (both sides changed the same group → conflict).
    let base_updated_at: Option<String> = {
        let conn: &Connection = &guard;
        conn.query_row("SELECT updated_at FROM entries WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .ok()
    };
    let tx = guard.transaction().map_err(WireError::from)?;
    if let Some(t) = &title {
        tx.execute(
            "UPDATE entries SET title = ?1 WHERE id = ?2",
            rusqlite::params![t, id],
        )
        .map_err(WireError::from)?;
    }
    if let Some(d) = &entry_date {
        tx.execute(
            "UPDATE entries SET entry_date = ?1 WHERE id = ?2",
            rusqlite::params![d, id],
        )
        .map_err(WireError::from)?;
    }
    if let Some(m) = &mood {
        tx.execute(
            "UPDATE entries SET mood = ?1 WHERE id = ?2",
            rusqlite::params![m, id],
        )
        .map_err(WireError::from)?;
    }
    if let Some(b) = &body {
        // Encrypted rows count 0 (desktop rule: every read path reports 0
        // for ciphertext bodies).
        let encrypted: bool = tx
            .query_row(
                "SELECT is_encrypted FROM entries WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .unwrap_or(false);
        let wc = if encrypted {
            0
        } else {
            util::word_count(Some(b))
        };
        tx.execute(
            "UPDATE entries SET body = ?1, word_count = ?2 WHERE id = ?3",
            rusqlite::params![b, wc, id],
        )
        .map_err(WireError::from)?;
    }
    if let Some(lat) = latitude {
        tx.execute(
            "UPDATE entries SET latitude = ?1 WHERE id = ?2",
            rusqlite::params![lat, id],
        )
        .map_err(WireError::from)?;
    }
    if let Some(lng) = longitude {
        tx.execute(
            "UPDATE entries SET longitude = ?1 WHERE id = ?2",
            rusqlite::params![lng, id],
        )
        .map_err(WireError::from)?;
    }
    if let Some(tags) = &tag_ids {
        // Retained associations keep their rows untouched — a delete-and-
        // reinsert would erase imported tracker readings
        // (entry_tags.tracking_value) on every ordinary save. Duplicate ids
        // in the payload are collapsed (the junction PK would reject them).
        let new_ids: Vec<i64> = {
            let mut v = tags.clone();
            v.sort_unstable();
            v.dedup();
            v
        };
        let keep = new_ids
            .iter()
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join(",");
        tx.execute(
            &format!("DELETE FROM entry_tags WHERE entry_id = ?1 AND tag_id NOT IN ({keep})"),
            rusqlite::params![id],
        )
        .map_err(WireError::from)?;
        for tid in new_ids {
            tx.execute(
                "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id, uuid) \
                 VALUES (?1, ?2, lower(hex(randomblob(16))))",
                rusqlite::params![id, tid],
            )
            .map_err(WireError::from)?;
        }
    }
    tx.execute(
        "UPDATE entries SET updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
        rusqlite::params![id],
    )
    .map_err(WireError::from)?;
    // Sync outbox: one op per touched field group (the desktop's push
    // contract is per-group LWW; body/mood/summary → content, title/
    // entry_date → meta). Tag edits are pull-covered only in v1 — the
    // desktop's entries push has no tags group.
    if body.is_some() || mood.is_some() {
        let mut data = serde_json::Map::new();
        if let Some(b) = &body {
            data.insert("body".into(), serde_json::json!(b));
        }
        if let Some(m) = &mood {
            data.insert("mood".into(), serde_json::json!(m));
        }
        enqueue_outbox(
            &tx,
            "entries",
            id,
            "update",
            "content",
            base_updated_at.as_deref(),
            &serde_json::Value::Object(data),
        )?;
    }
    if title.is_some() || entry_date.is_some() {
        let mut data = serde_json::Map::new();
        if let Some(t) = &title {
            data.insert("title".into(), serde_json::json!(t));
        }
        if let Some(d) = &entry_date {
            data.insert("entry_date".into(), serde_json::json!(d));
        }
        enqueue_outbox(
            &tx,
            "entries",
            id,
            "update",
            "meta",
            base_updated_at.as_deref(),
            &serde_json::Value::Object(data),
        )?;
    }
    tx.commit().map_err(WireError::from)?;
    {
        let conn: &Connection = &guard;
        match get_entry_row(conn, id)? {
            None => Err(WireError::internal("updated entry not readable")),
            Some((row, body)) => Ok(entry_json_full(conn, &row, &body)),
        }
    }
}

pub fn delete(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let mut guard = store.conn();
    {
        let conn: &Connection = &guard;
        if get_entry_row(conn, id)?.is_none() {
            return Err(WireError::not_found("Entry not found"));
        }
    }
    let base_updated_at: Option<String> = {
        let conn: &Connection = &guard;
        conn.query_row("SELECT updated_at FROM entries WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .ok()
    };
    let tx = guard.transaction().map_err(WireError::from)?;
    tx.execute(
        "UPDATE entries SET is_deleted = 1, deleted_at = CURRENT_TIMESTAMP, \
         updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
        [id],
    )
    .map_err(WireError::from)?;
    // Sync outbox: trash is a flags-group push (is_deleted travels as data,
    // never as a hard delete — the desktop's trash sweep owns purging).
    enqueue_outbox(
        &tx,
        "entries",
        id,
        "update",
        "flags",
        base_updated_at.as_deref(),
        &serde_json::json!({ "is_deleted": 1 }),
    )?;
    tx.commit().map_err(WireError::from)?;
    // 204 No Content — the SPA's DELETE paths expect an empty result.
    Ok(Value::Null)
}

pub fn restore(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let mut guard = store.conn();
    {
        let conn: &Connection = &guard;
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM entries WHERE id = ?1)",
                [id],
                |r| r.get(0),
            )
            .map_err(WireError::from)?;
        if !exists {
            return Err(WireError::not_found("Entry not found"));
        }
    }
    // The restore and its outbox op commit atomically — a crash between
    // them could not leave a restored entry whose restore never pushes.
    let base_updated_at: Option<String> = {
        let conn: &Connection = &guard;
        conn.query_row("SELECT updated_at FROM entries WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .ok()
    };
    let tx = guard.transaction().map_err(WireError::from)?;
    tx.execute(
        "UPDATE entries SET is_deleted = 0, deleted_at = NULL, updated_at = CURRENT_TIMESTAMP \
         WHERE id = ?1",
        [id],
    )
    .map_err(WireError::from)?;
    enqueue_outbox(
        &tx,
        "entries",
        id,
        "update",
        "flags",
        base_updated_at.as_deref(),
        &serde_json::json!({ "is_deleted": 0 }),
    )?;
    tx.commit().map_err(WireError::from)?;
    {
        let conn: &Connection = &guard;
        match get_entry_row(conn, id)? {
            None => Err(WireError::internal("restored entry not readable")),
            Some((row, body)) => Ok(entry_json_full(conn, &row, &body)),
        }
    }
}

pub fn purge(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    store.with(|conn| {
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM entries WHERE id = ?1 AND is_deleted = 1)",
                [id],
                |r| r.get(0),
            )
            .map_err(WireError::from)?;
        if !exists {
            return Err(WireError::not_found("Entry not found in trash"));
        }
        // FK ON DELETE CASCADE clears media/recordings/entry_events rows;
        // files don't exist on the phone until Phase D's media store lands.
        conn.execute("DELETE FROM entries WHERE id = ?1", [id])
            .map_err(WireError::from)?;
        Ok(Value::Null)
    })
}

pub fn trash(store: &Store, args: &Value) -> CmdResult {
    let offset = arg_i64(args, "offset")?;
    let limit = arg_i64(args, "limit")?;
    if offset < 0 {
        return Err(WireError::validation("offset must be >= 0"));
    }
    if !(1..=200).contains(&limit) {
        return Err(WireError::validation("limit must be between 1 and 200"));
    }
    store.with(|conn| {
        let total: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entries WHERE is_deleted = 1",
                [],
                |r| r.get(0),
            )
            .map_err(WireError::from)?;
        let mut stmt = conn
            .prepare(
                "SELECT id, entry_date, title, summary, mood, is_deleted, is_encrypted, latitude, \
                 longitude, location_name, template_id, created_at, updated_at, body, deleted_at \
                 FROM entries WHERE is_deleted = 1 \
                 ORDER BY deleted_at IS NULL, deleted_at DESC LIMIT ?1 OFFSET ?2",
            )
            .map_err(WireError::from)?;
        let rows = stmt
            .query_map(rusqlite::params![limit, offset], |row| {
                let entry = read_entry(row)?;
                let body: String = row.get(13)?;
                let deleted_at: Option<String> = row.get(14)?;
                Ok((entry, body, deleted_at))
            })
            .map_err(WireError::from)?;
        let mut items = Vec::new();
        for row in rows {
            let (entry, body, deleted_at) = row.map_err(WireError::from)?;
            // deleted_at falls back to updated_at (router contract).
            let at = deleted_at.unwrap_or_else(|| entry.updated_at.clone());
            let snippet = if entry.is_encrypted {
                ""
            } else {
                snippet(&body, 300)
            };
            items.push(json!({
                "id": entry.id,
                "entry_date": entry.entry_date,
                "title": entry.title,
                "body_snippet": snippet,
                "mood": entry.mood,
                "is_encrypted": entry.is_encrypted,
                "tags": tags_json(conn, entry.id, false),
                "media_count": media_count(conn, entry.id),
                "has_recording": has_recording(conn, entry.id),
                "deleted_at": util::iso_ts(&at),
                "created_at": util::iso_ts(&entry.created_at),
            }));
        }
        Ok(json!({ "items": items, "total": total, "offset": offset, "limit": limit }))
    })
}

pub fn trash_empty(store: &Store) -> CmdResult {
    store.with(|conn| {
        let purged = conn
            .execute("DELETE FROM entries WHERE is_deleted = 1", [])
            .map_err(WireError::from)?;
        Ok(json!({ "purged": purged }))
    })
}

pub fn merge(store: &Store, args: &Value) -> CmdResult {
    // router.ts sends { entryIds: [...] }.
    let ids: Vec<i64> = match args.get("entryIds") {
        Some(Value::Array(a)) => a
            .iter()
            .map(|v| {
                v.as_i64()
                    .ok_or_else(|| WireError::validation("entry_ids must be integers"))
            })
            .collect::<Result<_, _>>()?,
        None | Some(Value::Null) => Vec::new(),
        Some(_) => return Err(WireError::validation("entry_ids must be a list")),
    };
    let mut unique = ids;
    unique.sort_unstable();
    unique.dedup();
    if unique.len() < 2 {
        return Err(WireError::validation(
            "Merging requires at least two entries",
        ));
    }

    let mut guard = store.conn();
    // Reads and the merge plan happen on an immutable borrow; the writes
    // below need the guard mutable for the transaction.
    let (survivor_id, source_ids, merged_body, merged_title, merged_mood) = {
        let conn: &Connection = &guard;
        let mut entries = Vec::new();
        for id in &unique {
            match get_entry_row(conn, *id)? {
                None => return Err(WireError::not_found("Entry not found")),
                Some(pair) => entries.push(pair),
            }
        }
        let date = entries[0].0.entry_date.clone();
        if entries.iter().any(|(e, _)| e.entry_date != date) {
            return Err(WireError::validation(
                "Only entries from the same day can be merged",
            ));
        }
        if entries.iter().any(|(e, _)| e.is_encrypted) {
            return Err(WireError::validation("Encrypted entries cannot be merged"));
        }
        // Survivor = earliest (created_at, id); bodies concatenate
        // chronologically separated by a Markdown rule.
        entries.sort_by_key(|(e, _)| (e.created_at.clone(), e.id));
        let survivor_id = entries[0].0.id;
        let source_ids: Vec<i64> = entries[1..].iter().map(|(e, _)| e.id).collect();
        let merged_body = entries
            .iter()
            .map(|(_, b)| b.as_str())
            .collect::<Vec<_>>()
            .join("\n\n---\n\n");
        // Desktop parity: Python's truthiness skips EMPTY strings too —
        // only a non-empty title/mood from an earlier entry wins.
        let merged_title = entries.iter().find_map(|(e, _)| {
            e.title
                .as_deref()
                .filter(|t| !t.is_empty())
                .map(str::to_owned)
        });
        let merged_mood = match entries[0].0.mood.as_deref() {
            Some(m) if !m.is_empty() => Some(m.to_owned()),
            _ => entries[1..].iter().find_map(|(e, _)| {
                e.mood
                    .as_deref()
                    .filter(|m| !m.is_empty())
                    .map(str::to_owned)
            }),
        };
        (
            survivor_id,
            source_ids,
            merged_body,
            merged_title,
            merged_mood,
        )
    };

    let tx = guard.transaction().map_err(WireError::from)?;
    tx.execute(
        "UPDATE entries SET body = ?1, word_count = ?2, title = COALESCE(?3, title), mood = ?4 \
         WHERE id = ?5",
        rusqlite::params![
            merged_body,
            util::word_count(Some(&merged_body)),
            merged_title,
            merged_mood,
            survivor_id
        ],
    )
    .map_err(WireError::from)?;
    // Union the MERGED entries' tags onto the survivor — strictly the
    // selected ids, never every live entry on the date (an unrelated
    // same-day entry's tags must not leak onto the survivor). The
    // tracking_value rides along, so merged tracker readings survive.
    let merged_ids = [survivor_id]
        .into_iter()
        .chain(source_ids.iter().copied())
        .map(|i| i.to_string())
        .collect::<Vec<_>>()
        .join(",");
    tx.execute(
        &format!(
            "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id, tracking_value, uuid) \
             SELECT ?1, tag_id, tracking_value, lower(hex(randomblob(16))) FROM entry_tags \
             WHERE entry_id IN ({merged_ids})"
        ),
        rusqlite::params![survivor_id],
    )
    .map_err(WireError::from)?;
    // Re-point children so the merged entry keeps the day's media,
    // recordings and events (purging sources would lose them).
    if !source_ids.is_empty() {
        let ids_sql = source_ids
            .iter()
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join(",");
        for table in ["media", "voice_recordings", "entry_events"] {
            tx.execute(
                &format!("UPDATE {table} SET entry_id = ?1 WHERE entry_id IN ({ids_sql})"),
                rusqlite::params![survivor_id],
            )
            .map_err(WireError::from)?;
        }
    }
    // Sources move to restorable trash.
    for id in &source_ids {
        tx.execute(
            "UPDATE entries SET is_deleted = 1, deleted_at = CURRENT_TIMESTAMP, \
             updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
            [id],
        )
        .map_err(WireError::from)?;
    }
    // Sync outbox: the survivor's merged content + meta push as updates; the
    // sources push their trash flags. The desktop then holds the same merge
    // (bodies concatenated, sources in its restorable trash).
    {
        // The bases are the PRE-merge timestamps, so a concurrent desktop
        // edit still surfaces as a conflict instead of being overwritten.
        let all_ids = [survivor_id]
            .into_iter()
            .chain(source_ids.iter().copied())
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join(",");
        let mut bases: std::collections::HashMap<i64, Option<String>> =
            std::collections::HashMap::new();
        {
            let mut stmt = tx
                .prepare(&format!(
                    "SELECT id, updated_at FROM entries WHERE id IN ({all_ids})"
                ))
                .map_err(WireError::from)?;
            let rows: Vec<(i64, Option<String>)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(WireError::from)?
                .filter_map(Result::ok)
                .collect();
            for (id, ts) in rows {
                bases.insert(id, ts);
            }
        }
        let survivor_base = bases.get(&survivor_id).cloned().flatten();
        enqueue_outbox(
            &tx,
            "entries",
            survivor_id,
            "update",
            "content",
            survivor_base.as_deref(),
            &serde_json::json!({ "body": merged_body, "mood": merged_mood }),
        )?;
        if merged_title.is_some() {
            enqueue_outbox(
                &tx,
                "entries",
                survivor_id,
                "update",
                "meta",
                survivor_base.as_deref(),
                &serde_json::json!({ "title": merged_title }),
            )?;
        }
        for id in &source_ids {
            enqueue_outbox(
                &tx,
                "entries",
                *id,
                "update",
                "flags",
                bases.get(id).cloned().flatten().as_deref(),
                &serde_json::json!({ "is_deleted": 1 }),
            )?;
        }
    }
    tx.commit().map_err(WireError::from)?;
    {
        let conn: &Connection = &guard;
        match get_entry_row(conn, survivor_id)? {
            None => Err(WireError::internal("merged entry not readable")),
            Some((row, body)) => Ok(entry_json_full(conn, &row, &body)),
        }
    }
}

pub fn search(store: &Store, args: &Value) -> CmdResult {
    let q = arg_str(args, "q")?;
    let offset = arg_i64(args, "offset")?;
    let limit = arg_i64(args, "limit")?;
    if q.trim().is_empty() {
        return Err(WireError::validation("q must not be empty"));
    }
    if offset < 0 {
        return Err(WireError::validation("offset must be >= 0"));
    }
    if !(1..=100).contains(&limit) {
        return Err(WireError::validation("limit must be between 1 and 100"));
    }
    let fts_query = util::sanitize_fts_query(&q);
    store.with(|conn| {
        // The desktop's fallback order: FTS5 with bm25 ranking first; on any
        // FTS error, ILIKE. Encrypted rows are never in the index, so they
        // can only match the fallback — matching the desktop's behaviour.
        let fts_sql = format!(
            "SELECT e.id, e.entry_date, e.title, e.summary, e.mood, e.is_deleted, e.is_encrypted, \
             e.latitude, e.longitude, e.location_name, e.template_id, e.created_at, e.updated_at, e.body \
             FROM entries_fts fts JOIN entries e ON e.id = fts.rowid \
             WHERE entries_fts MATCH ?1 AND e.is_deleted = 0 \
             ORDER BY bm25(entries_fts) LIMIT {limit} OFFSET {offset}"
        );
        let items = match select_list_items(conn, &fts_sql, &[&fts_query as &dyn rusqlite::ToSql]) {
            // Zero hits is NOT final (desktop contract): a substring query
            // like "cha" matches no FTS token but ILIKE finds "chai" — run
            // the fallback on an empty result set, exactly like the desktop.
            Ok(items) if !items.is_empty() => {
                let total: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM entries_fts fts JOIN entries e ON e.id = fts.rowid \
                         WHERE entries_fts MATCH ?1 AND e.is_deleted = 0",
                        [&fts_query],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                (items, total)
            }
            // An FTS error OR an empty FTS result both fall through to the
            // LIKE fallback (the desktop's contract).
            Err(_) | Ok(_) => {
                let pattern = format!("%{}%", q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
                let like_sql = format!(
                    "SELECT e.id, e.entry_date, e.title, e.summary, e.mood, e.is_deleted, \
                     e.is_encrypted, e.latitude, e.longitude, e.location_name, e.template_id, \
                     e.created_at, e.updated_at, e.body \
                     FROM entries e WHERE e.is_deleted = 0 AND e.is_encrypted = 0 \
                     AND (e.title LIKE ?1 ESCAPE '\\' OR e.body LIKE ?1 ESCAPE '\\') \
                     ORDER BY e.entry_date DESC, e.id DESC LIMIT {limit} OFFSET {offset}"
                );
                let items = select_list_items(conn, &like_sql, &[&pattern as &dyn rusqlite::ToSql])?;
                let total: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM entries e WHERE e.is_deleted = 0 AND e.is_encrypted = 0 \
                         AND (e.title LIKE ?1 ESCAPE '\\' OR e.body LIKE ?1 ESCAPE '\\')",
                        [&pattern],
                        |r| r.get(0),
                    )
                    .map_err(WireError::from)?;
                (items, total)
            }
        };
        let (items, total) = items;
        Ok(json!({ "items": items, "total": total, "offset": offset, "limit": limit }))
    })
}

pub fn calendar(store: &Store, args: &Value) -> CmdResult {
    let year = arg_i64(args, "year")?;
    let month = arg_i64(args, "month")?;
    validate_year_month(year, month)?;
    store.with(|conn| {
        let start = format!("{year:04}-{month:02}-01");
        let end = month_end(year, month);
        let mut stmt = conn
            .prepare(
                "SELECT id, entry_date, title, summary, mood, is_deleted, is_encrypted, latitude, \
                 longitude, location_name, template_id, created_at, updated_at, word_count \
                 FROM entries WHERE is_deleted = 0 AND entry_date >= ?1 AND entry_date < ?2 \
                 ORDER BY entry_date",
            )
            .map_err(WireError::from)?;
        let rows = stmt
            .query_map(rusqlite::params![start, end], |row| {
                let entry = read_entry(row)?;
                let word_count: Option<i64> = row.get(13)?;
                Ok((entry, word_count))
            })
            .map_err(WireError::from)?;
        let mut items = Vec::new();
        for row in rows {
            let (entry, word_count) = row.map_err(WireError::from)?;
            // Encrypted rows report 0 (ciphertext is not words).
            let wc = if entry.is_encrypted {
                0
            } else {
                word_count.unwrap_or(0)
            };
            items.push(entry_json_calendar(conn, &entry, wc));
        }
        Ok(Value::Array(items))
    })
}

pub fn on_this_day(store: &Store) -> CmdResult {
    let today = util::today_days();
    let (y, m, d) = util::civil_from_days(today);
    // Feb 29 entries surface on Feb 28 of a non-leap year (desktop parity).
    let mut patterns = vec![format!("{m:02}-{d:02}")];
    if m == 2 && d == 28 && !util::is_leap(y) {
        patterns.push("02-29".to_string());
    }
    store.with(|conn| {
        let placeholders = vec!["?"; patterns.len()].join(",");
        let params: Vec<String> = patterns.clone();
        let refs: Vec<&dyn rusqlite::ToSql> =
            params.iter().map(|p| p as &dyn rusqlite::ToSql).collect();
        let mut stmt = conn
            .prepare(&format!(
                "SELECT id, entry_date, title, summary, mood, is_deleted, is_encrypted, latitude, \
                 longitude, location_name, template_id, created_at, updated_at, word_count \
                 FROM entries WHERE is_deleted = 0 AND entry_date >= '0002-01-01' \
                 AND entry_date < ?1 AND strftime('%m-%d', entry_date) IN ({placeholders}) \
                 ORDER BY entry_date"
            ))
            .map_err(WireError::from)?;
        let year_start = format!("{y:04}-01-01");
        let mut query_params: Vec<&dyn rusqlite::ToSql> = vec![&year_start];
        query_params.extend(refs.iter().copied());
        let rows = stmt
            .query_map(query_params.as_slice(), |row| {
                let entry = read_entry(row)?;
                let word_count: Option<i64> = row.get(13)?;
                Ok((entry, word_count))
            })
            .map_err(WireError::from)?;
        let mut items = Vec::new();
        for row in rows {
            let (entry, word_count) = row.map_err(WireError::from)?;
            // Encrypted rows report 0 (ciphertext is not words).
            let wc = if entry.is_encrypted {
                0
            } else {
                word_count.unwrap_or(0)
            };
            items.push(entry_json_calendar(conn, &entry, wc));
        }
        Ok(Value::Array(items))
    })
}

pub fn stats(store: &Store, args: &Value) -> CmdResult {
    let weeks = arg_i64(args, "weeks")?;
    if !(1..=520).contains(&weeks) {
        return Err(WireError::validation("weeks must be between 1 and 520"));
    }
    let today = util::today_days();
    store.with(|conn| {
        let total_entries: i64 = conn
            .query_row("SELECT COUNT(*) FROM entries WHERE is_deleted = 0", [], |r| r.get(0))
            .map_err(WireError::from)?;
        // SUM of the maintained word_count; NULL-count rows (out-of-band
        // writes) fall back to a body scan, exactly like the desktop.
        let uncounted: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entries WHERE is_deleted = 0 AND is_encrypted = 0 \
                 AND word_count IS NULL",
                [],
                |r| r.get(0),
            )
            .map_err(WireError::from)?;
        let total_words = if uncounted > 0 {
            let mut stmt = conn
                .prepare("SELECT body FROM entries WHERE is_deleted = 0 AND is_encrypted = 0")
                .map_err(WireError::from)?;
            let rows = stmt
                .query_map([], |row| row.get::<_, Option<String>>(0))
                .map_err(WireError::from)?;
            let mut words = 0;
            for row in rows {
                words += util::word_count(row.map_err(WireError::from)?.as_deref());
            }
            words
        } else {
            conn.query_row(
                "SELECT COALESCE(SUM(word_count), 0) FROM entries WHERE is_deleted = 0 \
                 AND is_encrypted = 0",
                [],
                |r| r.get(0),
            )
            .map_err(WireError::from)?
        };

        // Distinct journaled days (year-1 tick artifacts excluded) drive the
        // streaks and the weekly histogram.
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT entry_date FROM entries WHERE is_deleted = 0 \
                 AND entry_date >= '0002-01-01' ORDER BY entry_date",
            )
            .map_err(WireError::from)?;
        let dates: Vec<i64> = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(WireError::from)?
            .filter_map(|r| r.ok())
            .filter_map(|s| parse_date(&s))
            .collect();
        let current_streak = current_streak(&dates, today);
        let longest_streak = longest_streak(&dates);

        // Weekly counts are per DISTINCT journaled day (the desktop counts
        // dates, not rows) over the trailing Monday-start window, zero-filled.
        let this_week = week_start(today);
        let mut per_week: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
        for d in &dates {
            *per_week.entry(week_start(*d)).or_insert(0) += 1;
        }
        let weekly: Vec<Value> = (0..weeks)
            .rev()
            .map(|i| {
                let start = this_week - i * 7;
                json!({ "week_start": format_date(start), "count": per_week.get(&start).copied().unwrap_or(0) })
            })
            .collect();

        let mut moods: Vec<Value> = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT mood, COUNT(*) FROM entries WHERE is_deleted = 0 AND mood IS NOT NULL \
                     GROUP BY mood ORDER BY COUNT(*) DESC, mood",
                )
                .map_err(WireError::from)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(json!({ "mood": row.get::<_, String>(0)?, "count": row.get::<_, i64>(1)? }))
                })
                .map_err(WireError::from)?;
            for row in rows {
                moods.push(row.map_err(WireError::from)?);
            }
        }
        let mut media: Vec<Value> = Vec::new();
        {
            let mut stmt = conn
                .prepare("SELECT media_type, COUNT(*) FROM media GROUP BY media_type")
                .map_err(WireError::from)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(json!({ "media_type": row.get::<_, String>(0)?, "count": row.get::<_, i64>(1)? }))
                })
                .map_err(WireError::from)?;
            for row in rows {
                media.push(row.map_err(WireError::from)?);
            }
        }

        Ok(json!({
            "total_entries": total_entries,
            "total_words": total_words,
            "current_streak": current_streak,
            "longest_streak": longest_streak,
            "weekly": weekly,
            "moods": moods,
            "media": media,
        }))
    })
}

// ── Validation helpers ──────────────────────────────────────────────────────

fn validate_year_month(year: i64, month: i64) -> Result<(), WireError> {
    if !(1..=9999).contains(&year) {
        return Err(WireError::validation("year must be between 1 and 9999"));
    }
    if !(1..=12).contains(&month) {
        return Err(WireError::validation("month must be between 1 and 12"));
    }
    Ok(())
}

/// Exclusive upper bound of the month: "YYYY-MM-01" of the next month.
fn month_end(year: i64, month: i64) -> String {
    if month == 12 {
        format!("{:04}-01-01", year + 1)
    } else {
        format!("{year:04}-{:02}-01", month + 1)
    }
}

/// Required-on-create nullable string with a length cap.
fn opt_string(
    v: Option<&Value>,
    field: &str,
    max_chars: usize,
) -> Result<Option<String>, WireError> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            if s.chars().count() > max_chars {
                return Err(WireError::validation(format!(
                    "{field} exceeds {max_chars} characters"
                )));
            }
            Ok(Some(s.clone()))
        }
        Some(_) => Err(WireError::validation(format!("{field} must be a string"))),
    }
}

/// PATCH nullable string: None = untouched, Some(None) = clear.
fn patch_opt_string(
    v: Option<&Value>,
    field: &str,
    max_chars: usize,
) -> Result<Option<Option<String>>, WireError> {
    match v {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(Value::String(s)) => {
            if s.chars().count() > max_chars {
                return Err(WireError::validation(format!(
                    "{field} exceeds {max_chars} characters"
                )));
            }
            Ok(Some(Some(s.clone())))
        }
        Some(_) => Err(WireError::validation(format!("{field} must be a string"))),
    }
}

fn opt_id(v: Option<&Value>, field: &str) -> Result<Option<i64>, WireError> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_i64()
            .map(Some)
            .ok_or_else(|| WireError::validation(format!("{field} must be an integer"))),
    }
}

fn opt_coords(payload: &Value) -> Result<(Option<f64>, Option<f64>), WireError> {
    let lat = match payload.get("latitude") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let f = v
                .as_f64()
                .ok_or_else(|| WireError::validation("latitude must be a number"))?;
            if !(-90.0..=90.0).contains(&f) {
                return Err(WireError::validation("latitude must be between -90 and 90"));
            }
            Some(f)
        }
    };
    let lng = match payload.get("longitude") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let f = v
                .as_f64()
                .ok_or_else(|| WireError::validation("longitude must be a number"))?;
            if !(-180.0..=180.0).contains(&f) {
                return Err(WireError::validation(
                    "longitude must be between -180 and 180",
                ));
            }
            Some(f)
        }
    };
    Ok((lat, lng))
}

fn patch_opt_coord(
    v: Option<&Value>,
    field: &str,
    min: f64,
    max: f64,
) -> Result<Option<Option<f64>>, WireError> {
    match v {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(v) => {
            let f = v
                .as_f64()
                .ok_or_else(|| WireError::validation(format!("{field} must be a number")))?;
            if !(min..=max).contains(&f) {
                return Err(WireError::validation(format!(
                    "{field} must be between {min} and {max}"
                )));
            }
            Ok(Some(Some(f)))
        }
    }
}

fn current_streak(dates: &[i64], today: i64) -> i64 {
    let set: std::collections::HashSet<i64> = dates.iter().copied().collect();
    let mut start = today;
    if !set.contains(&start) {
        start -= 1; // a streak alive until yesterday still counts
    }
    let mut streak = 0;
    let mut d = start;
    while set.contains(&d) {
        streak += 1;
        d -= 1;
    }
    streak
}

fn longest_streak(dates: &[i64]) -> i64 {
    let mut longest = 0;
    let mut run = 0;
    let mut prev: Option<i64> = None;
    for d in dates {
        run = match prev {
            Some(p) if *d == p + 1 => run + 1,
            _ => 1,
        };
        longest = longest.max(run);
        prev = Some(*d);
    }
    longest
}
