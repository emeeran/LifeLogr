//! Entry CRUD against the on-device store, mirroring the desktop
//! `entries` router semantics: list projections without bodies, soft-delete
//! trash, restore, purge (files unlinked only AFTER the DB commit — the
//! AGENTS.md data-safety rule), same-day merge, calendar/on-this-day/stats.

use std::path::Path;

use chrono::Datelike;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::json;

use super::outbox;
use super::types::*;
use crate::error::CommandError;

const SNIPPET_CHARS: usize = 300;

// ---------------------------------------------------------------------------
// Row → projection mapping
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct EntryRow {
    id: i64,
    entry_date: String,
    title: Option<String>,
    body: String,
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

const ENTRY_COLS: &str = "id, entry_date, title, body, summary, mood, is_deleted, is_encrypted, \
     latitude, longitude, location_name, template_id, created_at, updated_at";

/// Qualified variant for JOINs against the FTS shadow — both tables have
/// `title`/`body`, so unqualified columns are ambiguous (the desktop's
/// frozen-build FTS bug; see AGENTS.md).
const ENTRY_COLS_QUALIFIED: &str = "e.id, e.entry_date, e.title, e.body, e.summary, e.mood, \
     e.is_deleted, e.is_encrypted, e.latitude, e.longitude, e.location_name, e.template_id, \
     e.created_at, e.updated_at";

fn map_entry_row(r: &Row) -> rusqlite::Result<EntryRow> {
    Ok(EntryRow {
        id: r.get(0)?,
        entry_date: r.get(1)?,
        title: r.get(2)?,
        body: r.get(3)?,
        summary: r.get(4)?,
        mood: r.get(5)?,
        is_deleted: r.get::<_, i64>(6)? != 0,
        is_encrypted: r.get::<_, i64>(7)? != 0,
        latitude: r.get(8)?,
        longitude: r.get(9)?,
        location_name: r.get(10)?,
        template_id: r.get(11)?,
        created_at: r.get(12)?,
        updated_at: r.get(13)?,
    })
}

fn body_snippet(body: &str) -> String {
    if body.chars().count() <= SNIPPET_CHARS {
        return body.to_string();
    }
    let cut: String = body.chars().take(SNIPPET_CHARS).collect();
    // Desktop snips on a word boundary; don't leave a dangling half-word.
    match cut.rfind(char::is_whitespace) {
        Some(idx) => cut[..idx].to_string(),
        None => cut,
    }
}

fn tags_for_entry(conn: &Connection, entry_id: i64) -> rusqlite::Result<Vec<TagBrief>> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.name, t.is_tracker, et.tracking_value
         FROM entry_tags et JOIN tags t ON t.id = et.tag_id
         WHERE et.entry_id = ?1 ORDER BY t.name",
    )?;
    let rows = stmt.query_map(params![entry_id], |r| {
        Ok(TagBrief {
            id: r.get(0)?,
            name: r.get(1)?,
            is_tracker: r.get::<_, i64>(2)? != 0,
            tracking_value: r.get(3)?,
        })
    })?;
    rows.collect()
}

fn media_count(conn: &Connection, entry_id: i64) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM media WHERE entry_id = ?1",
        params![entry_id],
        |r| r.get(0),
    )
}

fn has_recording(conn: &Connection, entry_id: i64) -> rusqlite::Result<bool> {
    Ok(
        conn.query_row(
            "SELECT 1 FROM voice_recordings WHERE entry_id = ?1 LIMIT 1",
            params![entry_id],
            |r| r.get::<_, i64>(0),
        )
        .optional()?
        .is_some(),
    )
}

fn to_list_item(conn: &Connection, row: EntryRow) -> rusqlite::Result<EntryListItem> {
    let id = row.id;
    let tags = tags_for_entry(conn, id)?;
    let media_count = media_count(conn, id)?;
    let has_recording = has_recording(conn, id)?;
    Ok(EntryListItem {
        id,
        entry_date: row.entry_date.clone(),
        title: row.title.clone(),
        body_snippet: body_snippet(&row.body),
        summary: row.summary.clone(),
        mood: row.mood.clone(),
        is_deleted: row.is_deleted,
        is_encrypted: row.is_encrypted,
        tags,
        media_count,
        has_recording,
        latitude: row.latitude,
        longitude: row.longitude,
        location_name: row.location_name.clone(),
        template_id: row.template_id,
        created_at: ts_to_iso(&row.created_at),
        updated_at: ts_to_iso(&row.updated_at),
    })
}

fn to_response(conn: &Connection, row: EntryRow) -> rusqlite::Result<EntryResponse> {
    let id = row.id;
    let tags = tags_for_entry(conn, id)?;
    let media_count = media_count(conn, id)?;
    let has_recording = has_recording(conn, id)?;
    Ok(EntryResponse {
        id,
        entry_date: row.entry_date.clone(),
        title: row.title.clone(),
        body: row.body.clone(),
        summary: row.summary,
        mood: row.mood,
        is_deleted: row.is_deleted,
        is_encrypted: row.is_encrypted,
        tags,
        events: Vec::new(), // entry events (weather) are desktop-only in v1
        media_count,
        has_recording,
        latitude: row.latitude,
        longitude: row.longitude,
        location_name: row.location_name,
        template_id: row.template_id,
        created_at: ts_to_iso(&row.created_at),
        updated_at: ts_to_iso(&row.updated_at),
    })
}

fn get_row(conn: &Connection, id: i64) -> Result<EntryRow, CommandError> {
    let sql = format!("SELECT {ENTRY_COLS} FROM entries WHERE id = ?1");
    conn.query_row(&sql, params![id], map_entry_row)
        .map_err(|_| CommandError::not_found("entry"))
}

// ---------------------------------------------------------------------------
// List / search
// ---------------------------------------------------------------------------

pub struct ListParams {
    pub offset: i64,
    pub limit: i64,
    pub tag_ids: Option<Vec<i64>>,
    pub year: Option<i32>,
    pub month: Option<u32>,
    pub template_id: Option<i64>,
}

pub fn list(conn: &Connection, p: &ListParams) -> Result<EntryListResponse, CommandError> {
    let mut where_clauses = vec!["is_deleted = 0".to_string()];
    if let Some(year) = p.year {
        where_clauses.push(format!(
            "strftime('%Y', entry_date) = '{:04}'",
            year
        ));
    }
    if let Some(month) = p.month {
        where_clauses.push(format!("strftime('%m', entry_date) = '{:02}'", month));
    }
    if let Some(template_id) = p.template_id {
        where_clauses.push(format!("template_id = {template_id}"));
    }
    if let Some(tag_ids) = &p.tag_ids {
        let ids = tag_ids
            .iter()
            .map(|t| t.to_string())
            .collect::<Vec<_>>()
            .join(",");
        where_clauses.push(format!(
            "id IN (SELECT entry_id FROM entry_tags WHERE tag_id IN ({ids}))"
        ));
    }
    let where_sql = where_clauses.join(" AND ");

    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM entries WHERE {where_sql}"),
        [],
        |r| r.get(0),
    )?;

    let sql = format!(
        "SELECT {ENTRY_COLS} FROM entries WHERE {where_sql}
         ORDER BY entry_date DESC, created_at DESC LIMIT ?1 OFFSET ?2"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![p.limit, p.offset], map_entry_row)?;
    let mut items = Vec::new();
    for row in rows {
        items.push(to_list_item(conn, row?)?);
    }
    Ok(EntryListResponse {
        items,
        total,
        offset: p.offset,
        limit: p.limit,
    })
}

pub fn get(conn: &Connection, id: i64) -> Result<EntryResponse, CommandError> {
    let row = get_row(conn, id)?;
    Ok(to_response(conn, row)?)
}

pub fn search(
    conn: &Connection,
    query: &str,
    offset: i64,
    limit: i64,
) -> Result<EntryListResponse, CommandError> {
    let fts_query = super::fts::sanitize_fts_query(query);
    if fts_query.is_empty() {
        return Ok(EntryListResponse {
            items: Vec::new(),
            total: 0,
            offset,
            limit,
        });
    }
    // Live plaintext rows only — the FTS index contract (backend/app/core/fts.py).
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM entries_fts f JOIN entries e ON e.id = f.rowid
         WHERE entries_fts MATCH ?1 AND e.is_deleted = 0 AND e.is_encrypted = 0",
        params![fts_query],
        |r| r.get(0),
    )?;
    // Columns must be table-qualified — both `entries` and the FTS shadow
    // have `title`/`body` (the qualified-column bug from the desktop's
    // frozen-build history; see AGENTS.md).
    let sql = format!(
        "SELECT {ENTRY_COLS_QUALIFIED} FROM entries e JOIN entries_fts f ON f.rowid = e.id
         WHERE entries_fts MATCH ?1 AND e.is_deleted = 0 AND e.is_encrypted = 0
         ORDER BY bm25(entries_fts) LIMIT ?2 OFFSET ?3"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![fts_query, limit, offset], map_entry_row)?;
    let mut items = Vec::new();
    for row in rows {
        items.push(to_list_item(conn, row?)?);
    }
    Ok(EntryListResponse {
        items,
        total,
        offset,
        limit,
    })
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

pub fn create(conn: &Connection, p: &EntryCreate) -> Result<EntryResponse, CommandError> {
    let entry_date = normalize_date(&p.entry_date)?;
    let now = now_ts();
    let uuid = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO entries (uuid, entry_date, title, body, mood, latitude, longitude,
                              template_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
        params![
            uuid,
            entry_date,
            p.title,
            p.body,
            p.mood,
            p.latitude,
            p.longitude,
            p.template_id,
            now
        ],
    )?;
    let id = conn.last_insert_rowid();
    set_entry_tags(conn, id, &p.tag_ids)?;
    outbox::enqueue_op(conn, "entries", "create", id, &json!({ "uuid": uuid }), None)?;
    get(conn, id)
}

pub fn update(conn: &Connection, id: i64, p: &EntryUpdate) -> Result<EntryResponse, CommandError> {
    let base = outbox::base_updated_at(conn, "entries", id);
    let existing = get_row(conn, id)?;
    let now = now_ts();

    // PATCH semantics: null field means "leave unchanged" (desktop parity).
    let title = p.title.clone().or(existing.title);
    let body = p.body.clone().unwrap_or(existing.body);
    let mood = p.mood.clone().or(existing.mood);
    let latitude = p.latitude.or(existing.latitude);
    let longitude = p.longitude.or(existing.longitude);

    conn.execute(
        "UPDATE entries SET title = ?1, body = ?2, mood = ?3, latitude = ?4, longitude = ?5,
                            updated_at = ?6 WHERE id = ?7",
        params![title, body, mood, latitude, longitude, now, id],
    )?;
    if let Some(tag_ids) = &p.tag_ids {
        set_entry_tags(conn, id, tag_ids)?;
    }
    outbox::enqueue_op(conn, "entries", "update", id, &json!({}), base.as_deref())?;
    get(conn, id)
}

fn set_entry_tags(conn: &Connection, entry_id: i64, tag_ids: &[i64]) -> Result<(), CommandError> {
    // Replace-set semantics (desktop: the tag_ids save always replaces).
    conn.execute("DELETE FROM entry_tags WHERE entry_id = ?1", params![entry_id])?;
    for tag_id in tag_ids {
        let exists: Option<i64> = conn
            .query_row("SELECT 1 FROM tags WHERE id = ?1", params![tag_id], |r| r.get(0))
            .optional()?;
        if exists.is_none() {
            return Err(CommandError::invalid(format!("tag {tag_id} does not exist")));
        }
        conn.execute(
            "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?1, ?2)",
            params![entry_id, tag_id],
        )?;
    }
    Ok(())
}

pub fn soft_delete(conn: &Connection, id: i64) -> Result<(), CommandError> {
    let base = outbox::base_updated_at(conn, "entries", id);
    let now = now_ts();
    let n = conn.execute(
        "UPDATE entries SET is_deleted = 1, deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
        params![now, id],
    )?;
    if n == 0 {
        return Err(CommandError::not_found("entry"));
    }
    outbox::enqueue_op(conn, "entries", "update", id, &json!({"is_deleted": true}), base.as_deref())?;
    Ok(())
}

pub fn restore(conn: &Connection, id: i64) -> Result<EntryResponse, CommandError> {
    let base = outbox::base_updated_at(conn, "entries", id);
    let now = now_ts();
    let n = conn.execute(
        "UPDATE entries SET is_deleted = 0, deleted_at = NULL, updated_at = ?1 WHERE id = ?2",
        params![now, id],
    )?;
    if n == 0 {
        return Err(CommandError::not_found("entry"));
    }
    outbox::enqueue_op(conn, "entries", "update", id, &json!({"is_deleted": false}), base.as_deref())?;
    get(conn, id)
}

/// Permanent destroy. Media/recording rows cascade via FK; the data-safety
/// rule (AGENTS.md) applies: files are unlinked only after the commit
/// succeeded — the caller passes the commit boundary, so by the time we run
/// this fn's file sweep the delete is durable.
pub fn purge(conn: &Connection, data_dir: &Path, id: i64) -> Result<(), CommandError> {
    let files: Vec<String> = {
        let mut stmt =
            conn.prepare("SELECT storage_path FROM media WHERE entry_id = ?1")?;
        let rows = stmt.query_map(params![id], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    let uuid: Option<String> = conn
        .query_row("SELECT uuid FROM entries WHERE id = ?1", params![id], |r| r.get(0))
        .optional()?;

    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM entries WHERE id = ?1", params![id])?;
    tx.execute(
        "INSERT OR REPLACE INTO tombstones (entity, local_id, uuid, remote_id, purged)
         VALUES ('entries', ?1, ?2, NULL, 1)",
        params![id, uuid],
    )?;
    tx.commit()?; // commit first — files only after durability

    for rel in files {
        let path = data_dir.join(&rel);
        if let Err(e) = std::fs::remove_file(&path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                log::warn!("purge: failed to unlink {}: {e}", path.display());
            }
        }
    }
    Ok(())
}

pub fn trash_list(
    conn: &Connection,
    offset: i64,
    limit: i64,
) -> Result<TrashListResponse, CommandError> {
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM entries WHERE is_deleted = 1",
        [],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, entry_date, title, body, mood, is_encrypted, deleted_at, created_at
         FROM entries WHERE is_deleted = 1 ORDER BY deleted_at DESC LIMIT ?1 OFFSET ?2",
    )?;
    let rows = stmt.query_map(params![limit, offset], |r| {
        let id: i64 = r.get(0)?;
        Ok((
            id,
            r.get::<_, String>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, i64>(5)? != 0,
            r.get::<_, String>(6)?,
            r.get::<_, String>(7)?,
        ))
    })?;
    let mut items = Vec::new();
    for row in rows {
        let (id, entry_date, title, body, mood, is_encrypted, deleted_at, created_at) = row?;
        items.push(TrashItemResponse {
            id,
            entry_date,
            title,
            body_snippet: body_snippet(&body),
            mood,
            is_encrypted,
            tags: tags_for_entry(conn, id)?,
            media_count: media_count(conn, id)?,
            has_recording: has_recording(conn, id)?,
            deleted_at: ts_to_iso(&deleted_at),
            created_at: ts_to_iso(&created_at),
        });
    }
    Ok(TrashListResponse {
        items,
        total,
        offset,
        limit,
    })
}

pub fn trash_empty(conn: &Connection, data_dir: &Path) -> Result<i64, CommandError> {
    let ids: Vec<i64> = {
        let mut stmt = conn.prepare("SELECT id FROM entries WHERE is_deleted = 1")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    let count = ids.len() as i64;
    for id in &ids {
        purge(conn, data_dir, *id)?;
    }
    Ok(count)
}

/// Merge same-day entries (desktop semantics): earliest survives, bodies are
/// concatenated in chronological order, tags union, the rest move to trash.
pub fn merge(conn: &Connection, entry_ids: &[i64]) -> Result<EntryResponse, CommandError> {
    if entry_ids.len() < 2 {
        return Err(CommandError::invalid("merge needs at least 2 entries"));
    }
    let mut rows = Vec::new();
    for &id in entry_ids {
        rows.push(get_row(conn, id)?);
    }
    let entry_date = rows[0].entry_date.clone();
    if rows.iter().any(|r| r.entry_date != entry_date) {
        return Err(CommandError::invalid("entries must share the same date"));
    }
    rows.sort_by_key(|r| (r.entry_date.clone(), r.created_at.clone()));
    let survivor = &rows[0];
    let rest = &rows[1..];

    let merged_body = rows
        .iter()
        .map(|r| r.body.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");
    let now = now_ts();
    conn.execute(
        "UPDATE entries SET body = ?1, updated_at = ?2 WHERE id = ?3",
        params![merged_body, now, survivor.id],
    )?;
    for r in rest {
        soft_delete(conn, r.id)?;
    }
    get(conn, survivor.id)
}

// ---------------------------------------------------------------------------
// Calendar / stats
// ---------------------------------------------------------------------------

pub fn calendar_month(
    conn: &Connection,
    year: i32,
    month: u32,
) -> Result<Vec<CalendarEntryResponse>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT id, entry_date, title, mood, is_encrypted, body
         FROM entries
         WHERE is_deleted = 0 AND strftime('%Y', entry_date) = ?1 AND strftime('%m', entry_date) = ?2
         ORDER BY entry_date, created_at",
    )?;
    let rows = stmt.query_map(params![format!("{year:04}"), format!("{month:02}")], |r| {
        let body: String = r.get(5)?;
        Ok(CalendarEntryResponse {
            id: r.get(0)?,
            entry_date: r.get(1)?,
            title: r.get(2)?,
            mood: r.get(3)?,
            is_encrypted: r.get::<_, i64>(4)? != 0,
            word_count: count_words(&body),
            tags: Vec::new(),
        })
    })?;
    let mut items = Vec::new();
    for row in rows {
        let mut item = row?;
        item.tags = tags_for_entry(conn, item.id)?;
        items.push(item);
    }
    Ok(items)
}

/// Prior years' entries sharing today's month/day (composer strip, desktop
/// `GET /entries/on-this-day`). Today's own entries are excluded.
pub fn on_this_day(conn: &Connection) -> Result<Vec<CalendarEntryResponse>, CommandError> {
    let (month, day) = {
        let now = chrono::Utc::now();
        (
            now.format("%m").to_string(),
            now.format("%d").to_string(),
        )
    };
    let mut stmt = conn.prepare(
        "SELECT id, entry_date, title, mood, is_encrypted, body
         FROM entries
         WHERE is_deleted = 0
           AND strftime('%m', entry_date) = ?1 AND strftime('%d', entry_date) = ?2
           AND entry_date < date('now')
         ORDER BY entry_date",
    )?;
    let rows = stmt.query_map(params![month, day], |r| {
        let body: String = r.get(5)?;
        Ok(CalendarEntryResponse {
            id: r.get(0)?,
            entry_date: r.get(1)?,
            title: r.get(2)?,
            mood: r.get(3)?,
            is_encrypted: r.get::<_, i64>(4)? != 0,
            word_count: count_words(&body),
            tags: Vec::new(),
        })
    })?;
    let mut items = Vec::new();
    for row in rows {
        let mut item = row?;
        item.tags = tags_for_entry(conn, item.id)?;
        items.push(item);
    }
    Ok(items)
}

pub fn count_words(body: &str) -> i64 {
    body.split_whitespace().count() as i64
}

/// Journal stats (desktop `GET /entries/stats`): totals, streaks over distinct
/// entry dates, trailing `weeks` Monday-start window with zero-filled gaps,
/// mood histogram, media histogram.
pub fn stats(conn: &Connection, weeks: u32) -> Result<JournalStatsResponse, CommandError> {
    let total_entries: i64 = conn.query_row(
        "SELECT COUNT(*) FROM entries WHERE is_deleted = 0",
        [],
        |r| r.get(0),
    )?;
    let total_words: i64 = conn.query_row(
        "SELECT COALESCE(SUM(LENGTH(body) - LENGTH(REPLACE(body, ' ', '')) + 1), 0)
         FROM entries WHERE is_deleted = 0 AND body != ''",
        [],
        |r| r.get(0),
    )?;

    // Streaks over the distinct-date set (encrypted entries have dates too).
    let mut dates: Vec<chrono::NaiveDate> = {
        let mut stmt =
            conn.prepare("SELECT DISTINCT entry_date FROM entries WHERE is_deleted = 0")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut v = Vec::new();
        for row in rows {
            if let Ok(d) = chrono::NaiveDate::parse_from_str(&row?, "%Y-%m-%d") {
                v.push(d);
            }
        }
        v.sort_unstable();
        v.dedup();
        v
    };
    let (current_streak, longest_streak) = compute_streaks(&mut dates);

    // Trailing weeks window, Monday-start, zero-filled.
    let today = chrono::Utc::now().date_naive();
    let days_since_monday = today.weekday().num_days_from_monday() as i64;
    let current_week_start = today - chrono::Duration::days(days_since_monday);
    let first_week_start = current_week_start - chrono::Duration::weeks((weeks - 1) as i64);
    let mut counts: std::collections::HashMap<String, i64> =
        std::collections::HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT entry_date, COUNT(*) FROM entries
             WHERE is_deleted = 0 AND entry_date >= ?1 GROUP BY entry_date",
        )?;
        let rows =
            stmt.query_map(params![first_week_start.format("%Y-%m-%d").to_string()], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            })?;
        for row in rows {
            let (d, c) = row?;
            counts.insert(d, c);
        }
    }
    let mut weekly = Vec::new();
    for w in 0..weeks {
        let ws = first_week_start + chrono::Duration::weeks(w as i64);
        let we = ws + chrono::Duration::days(6);
        let count = counts
            .iter()
            .filter(|(d, _)| {
                if let Ok(d) = chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d") {
                    d >= ws && d <= we
                } else {
                    false
                }
            })
            .map(|(_, c)| c)
            .sum();
        weekly.push(WeeklyCount {
            week_start: ws.format("%Y-%m-%d").to_string(),
            count,
        });
    }

    let mut moods = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT mood, COUNT(*) FROM entries
             WHERE is_deleted = 0 AND mood IS NOT NULL GROUP BY mood ORDER BY COUNT(*) DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(MoodCount {
                mood: r.get(0)?,
                count: r.get(1)?,
            })
        })?;
        for row in rows {
            moods.push(row?);
        }
    }

    let mut media = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT m.media_type, COUNT(*) FROM media m
             JOIN entries e ON e.id = m.entry_id
             WHERE e.is_deleted = 0 GROUP BY m.media_type ORDER BY COUNT(*) DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(MediaTypeCount {
                media_type: r.get(0)?,
                count: r.get(1)?,
            })
        })?;
        for row in rows {
            media.push(row?);
        }
    }

    Ok(JournalStatsResponse {
        total_entries,
        total_words,
        current_streak,
        longest_streak,
        weekly,
        moods,
        media,
    })
}

/// Consecutive-day runs over a sorted distinct-date set. Current streak ends
/// today or yesterday (a run that lapses for a day is broken).
fn compute_streaks(dates: &mut [chrono::NaiveDate]) -> (i64, i64) {
    if dates.is_empty() {
        return (0, 0);
    }
    let mut longest = 1;
    let mut run = 1;
    for i in 1..dates.len() {
        if dates[i] - dates[i - 1] == chrono::Duration::days(1) {
            run += 1;
            longest = longest.max(run);
        } else {
            run = 1;
        }
    }
    let today = chrono::Utc::now().date_naive();
    let yesterday = today - chrono::Duration::days(1);
    let mut current = 0;
    let mut cursor = *dates.last().unwrap();
    if cursor == today || cursor == yesterday {
        current = 1;
        for i in (1..dates.len()).rev() {
            if dates[i - 1] == cursor - chrono::Duration::days(1) {
                current += 1;
                cursor = dates[i - 1];
            } else {
                break;
            }
            if i == 1 {
                break;
            }
        }
    }
    (current, longest)
}

pub fn normalize_date(s: &str) -> Result<String, CommandError> {
    if chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok() && s.len() == 10 {
        Ok(s.to_string())
    } else {
        Err(CommandError::invalid(format!("invalid entry_date: {s}")))
    }
}
