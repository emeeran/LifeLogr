//! Reminders — desktop model parity (D6: `reminder_time` + `days_of_week`,
//! not cron). Hard delete on the desktop → tombstone here. The
//! re-register-on-every-change contract (FR-15, mirrors
//! `SchedulerService.sync_reminders()`) lives in commands::reminders.

use chrono::{Datelike, Duration as ChronoDuration, NaiveTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};

use super::outbox;
use super::types::{now_ts, ts_to_iso};
use crate::error::CommandError;

#[derive(Debug, Clone, serde::Serialize)]
pub struct ReminderResponse {
    pub id: i64,
    pub title: String,
    pub message: Option<String>,
    pub reminder_time: String,
    pub days_of_week: String,
    pub is_active: bool,
    pub last_fired_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

const COLS: &str =
    "id, title, message, reminder_time, days_of_week, is_active, last_fired_at, created_at, updated_at";

fn map_row(r: &rusqlite::Row) -> rusqlite::Result<ReminderResponse> {
    Ok(ReminderResponse {
        id: r.get(0)?,
        title: r.get(1)?,
        message: r.get(2)?,
        reminder_time: r.get(3)?,
        days_of_week: r.get(4)?,
        is_active: r.get::<_, i64>(5)? != 0,
        last_fired_at: r.get(6)?,
        created_at: ts_to_iso(&r.get::<_, String>(7)?),
        updated_at: ts_to_iso(&r.get::<_, String>(8)?),
    })
}

pub fn get_row(conn: &Connection, id: i64) -> Result<ReminderResponse, CommandError> {
    let sql = format!("SELECT {COLS} FROM reminders WHERE id = ?1");
    conn.query_row(&sql, params![id], |r| map_row(r))
        .map_err(|_| CommandError::not_found("reminder"))
}

pub fn list(conn: &Connection) -> Result<Vec<ReminderResponse>, CommandError> {
    let sql = format!("SELECT {COLS} FROM reminders ORDER BY reminder_time, id");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |r| map_row(r))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(CommandError::from)
}

fn validate(days: &str, time: &str) -> Result<(), CommandError> {
    if NaiveTime::parse_from_str(time, "%H:%M:%S").is_err()
        && NaiveTime::parse_from_str(time, "%H:%M").is_err()
    {
        return Err(CommandError::invalid(format!("invalid reminder_time: {time}")));
    }
    for d in days.split(',') {
        let d = d.trim();
        if d.is_empty() || d.parse::<u8>().map(|n| n > 6).unwrap_or(true) {
            return Err(CommandError::invalid(format!(
                "days_of_week entries must be 0-6 (0=Sunday): {days}"
            )));
        }
    }
    Ok(())
}

pub fn create(
    conn: &Connection,
    title: String,
    message: Option<String>,
    reminder_time: String,
    days_of_week: String,
) -> Result<ReminderResponse, CommandError> {
    let time = normalize_time(&reminder_time);
    validate(&days_of_week, &time)?;
    let uuid = uuid::Uuid::new_v4().to_string();
    let now = now_ts();
    conn.execute(
        "INSERT INTO reminders (uuid, title, message, reminder_time, days_of_week, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
        params![uuid, title.trim(), message, time, days_of_week, now],
    )?;
    let id = conn.last_insert_rowid();
    outbox::enqueue_op(conn, "reminders", "create", id, &serde_json::json!({"uuid": uuid}), None)?;
    get_row(conn, id)
}

fn normalize_time(t: &str) -> String {
    // Accept HH:MM (the UI input) → store HH:MM:SS (desktop parity).
    if t.len() == 5 && NaiveTime::parse_from_str(t, "%H:%M").is_ok() {
        format!("{t}:00")
    } else {
        t.to_string()
    }
}

pub fn update(conn: &Connection, id: i64, payload: &serde_json::Value) -> Result<ReminderResponse, CommandError> {
    let base = outbox::base_updated_at(conn, "reminders", id);
    let existing = get_row(conn, id)?;
    let get_str = |k: &str| payload.get(k).and_then(|v| v.as_str()).map(String::from);

    let title = get_str("title").unwrap_or(existing.title);
    let message = payload.get("message").map(|v| match v {
        serde_json::Value::Null => None,
        serde_json::Value::String(s) => Some(s.clone()),
        _ => existing.message.clone(),
    }).unwrap_or(existing.message);
    let time = get_str("reminder_time").map(|t| normalize_time(&t)).unwrap_or(existing.reminder_time);
    let days = get_str("days_of_week").unwrap_or(existing.days_of_week);
    let is_active = payload
        .get("is_active")
        .and_then(|v| v.as_bool())
        .unwrap_or(existing.is_active);
    validate(&days, &time)?;

    conn.execute(
        "UPDATE reminders SET title = ?1, message = ?2, reminder_time = ?3, days_of_week = ?4,
                            is_active = ?5, updated_at = ?6 WHERE id = ?7",
        params![title.trim(), message, time, days, is_active as i64, now_ts(), id],
    )?;
    outbox::enqueue_op(conn, "reminders", "update", id, &serde_json::json!({}), base.as_deref())?;
    get_row(conn, id)
}

pub fn delete(conn: &Connection, id: i64) -> Result<(), CommandError> {
    let uuid: Option<String> = conn
        .query_row("SELECT uuid FROM reminders WHERE id = ?1", params![id], |r| r.get(0))
        .optional()?;
    if uuid.is_none() {
        return Err(CommandError::not_found("reminder"));
    }
    conn.execute("DELETE FROM reminders WHERE id = ?1", params![id])?;
    outbox::enqueue_tombstone(conn, "reminders", id, uuid.as_deref(), None)?;
    Ok(())
}

/// Reminders with an occurrence between `from_ts` and `to_ts` (inclusive)
/// that hasn't fired in that window — the catch-up query (FR-16, parity with
/// `schedule_catchup`). Pure store logic so tests cover the math.
pub fn due_between(
    conn: &Connection,
    from_ts: &str,
    to_ts: &str,
) -> Result<Vec<ReminderResponse>, CommandError> {
    let candidates = list(conn)?;
    let from = parse_ts(from_ts);
    let to = parse_ts(to_ts);
    let (from, to) = match (from, to) {
        (Some(f), Some(t)) => (f, t),
        _ => return Err(CommandError::invalid("invalid catch-up window")),
    };
    let mut due = Vec::new();
    for r in candidates {
        if !r.is_active {
            continue;
        }
        let Some(fired) = r.last_fired_at.as_deref().and_then(parse_ts) else {
            // Never fired — due if any occurrence ≤ to.
            if next_occurrence_before(&r, to).is_some() {
                due.push(r);
            }
            continue;
        };
        // A reminder that already fired inside the window isn't due again;
        // one whose last fire is older than the window needs a catch-up.
        if fired < from && next_occurrence_before(&r, to).is_some() {
            due.push(r);
        }
    }
    Ok(due)
}

fn parse_ts(ts: &str) -> Option<chrono::NaiveDateTime> {
    chrono::NaiveDateTime::parse_from_str(ts, "%Y-%m-%dT%H:%M:%S")
        .ok()
        .or_else(|| chrono::NaiveDateTime::parse_from_str(ts, "%Y-%m-%d %H:%M:%S").ok())
}

/// Any occurrence of this reminder at or before `at` (since its creation).
fn next_occurrence_before(r: &ReminderResponse, at: chrono::NaiveDateTime) -> Option<chrono::NaiveDateTime> {
    let t = NaiveTime::parse_from_str(&r.reminder_time, "%H:%M:%S").ok()?;
    let days: Vec<u32> = r
        .days_of_week
        .split(',')
        .filter_map(|d| d.trim().parse::<u32>().ok())
        .collect();
    let mut day = at.date();
    for _ in 0..8 {
        // Desktop days_of_week: "0=Sunday..6" per the UI; chrono: Mon=0..Sun=6.
        let chrono_dow = day.weekday().num_days_from_monday();
        let desktop_dow = (chrono_dow + 1) % 7;
        if days.contains(&desktop_dow) {
            let occ = day.and_time(t);
            if occ <= at && occ >= parse_ts(&r.created_at).unwrap_or(occ) {
                return Some(occ);
            }
        }
        day -= ChronoDuration::days(1);
    }
    let _ = Utc::now();
    None
}

pub fn mark_fired(conn: &Connection, id: i64, at_ts: &str) -> Result<(), CommandError> {
    let base = outbox::base_updated_at(conn, "reminders", id);
    conn.execute(
        "UPDATE reminders SET last_fired_at = ?1, updated_at = ?1 WHERE id = ?2",
        params![at_ts, id],
    )?;
    outbox::enqueue_op(conn, "reminders", "update", id, &serde_json::json!({"fired": true}), base.as_deref())?;
    Ok(())
}
