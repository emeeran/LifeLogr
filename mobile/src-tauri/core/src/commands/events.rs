//! Calendar events — CRUD, windowed recurrence expansion, restorable trash
//! (Phase F1). The expansion engine is a line-for-line port of the desktop's
//! `EventService.expand_occurrences` (daily/weekly/monthly/yearly, interval,
//! weekdays, until, iteration budget), pinned by the same test cases
//! (`backend/tests/unit/test_event_recurrence.py` mirrored in
//! `tests/events_recurrence.rs`).
//!
//! Timestamps are stored and returned in the desktop API's canonical
//! `YYYY-MM-DDTHH:MM:SS` form (pydantic's isoformat); the sync apply
//! normalizes pulled rows to the same shape so window prefilter string
//! comparisons stay meaningful.

use chrono::{Datelike, Duration, NaiveDate, NaiveTime};
use rusqlite::Connection;
use serde_json::{json, Value};

use super::{arg_i64, arg_payload, arg_str};
use crate::error::{CmdResult, WireError};
use crate::store::Store;
use crate::util::iso_ts;

const TITLE_MAX_CHARS: usize = 255;
const DESCRIPTION_MAX_CHARS: usize = 100_000;
const COLOR_MAX_CHARS: usize = 20;
const WEEKDAYS_MAX_CHARS: usize = 13;
/// The desktop's per-event expansion cap (`_MAX_SERIES_ITERATIONS`).
const MAX_SERIES_ITERATIONS: u32 = 2000;
/// The desktop's trash listing cap (`_TRASH_LIST_CAP`).
const TRASH_LIST_CAP: i64 = 500;

const RECURRENCE_UNITS: [&str; 4] = ["daily", "weekly", "monthly", "yearly"];

// ── Parsing / normalization ────────────────────────────────────────────────

/// Parse a datetime from the wire (pydantic-accepted shapes) → canonical
/// `YYYY-MM-DDTHH:MM:SS`. Accepts "T" or space separators, with or without
/// seconds; a trailing offset/Z is rejected (the desktop stores naive local
/// times and the SPA sends them).
pub(crate) fn parse_dt(v: Option<&Value>, field: &str) -> Result<Option<String>, WireError> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(normalize_dt(s, field)?)),
        Some(_) => Err(WireError::validation(format!(
            "{field} must be a datetime string"
        ))),
    }
}

pub(crate) fn normalize_dt(s: &str, field: &str) -> Result<String, WireError> {
    let t = s.trim().replace(' ', "T");
    for fmt in ["%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M"] {
        if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(&t, fmt) {
            return Ok(dt.format("%Y-%m-%dT%H:%M:%S").to_string());
        }
    }
    // Date-only (the shared CalendarGrid passes the grid's first DAY):
    // midnight, exactly what the desktop's pydantic datetime does with it.
    if let Ok(d) = chrono::NaiveDate::parse_from_str(&t, "%Y-%m-%d") {
        return Ok(d
            .and_hms_opt(0, 0, 0)
            .expect("midnight is valid")
            .to_string());
    }
    Err(WireError::validation(format!(
        "{field} must be YYYY-MM-DD[ HH:MM[:SS]]"
    )))
}

fn parse_date(s: &str, field: &str) -> Result<NaiveDate, WireError> {
    NaiveDate::parse_from_str(s, "%Y-%m-%d")
        .map_err(|_| WireError::validation(format!("{field} must be a YYYY-MM-DD date")))
}

/// The stored timestamp text → a NaiveDateTime (both separators accepted).
fn stored_dt(s: &str) -> Option<chrono::NaiveDateTime> {
    chrono::NaiveDateTime::parse_from_str(&s.replace(' ', "T"), "%Y-%m-%dT%H:%M:%S").ok()
}

// ── Validation (the desktop EventCreate/EventUpdate shape rules) ───────────

fn valid_recurrence(unit: &str) -> Result<(), WireError> {
    if RECURRENCE_UNITS.contains(&unit) {
        Ok(())
    } else {
        Err(WireError::validation(
            "recurrence must be daily|weekly|monthly|yearly",
        ))
    }
}

fn valid_weekdays(weekdays: &str, recurrence: Option<&str>) -> Result<Vec<u32>, WireError> {
    let mut days = Vec::new();
    for token in weekdays.split(',').map(str::trim).filter(|t| !t.is_empty()) {
        let day: u32 = token.parse().map_err(|_| {
            WireError::validation(format!("invalid weekday token {token:?} (0=Mon..6=Sun)"))
        })?;
        if day > 6 {
            return Err(WireError::validation(format!(
                "invalid weekday token {token:?} (0=Mon..6=Sun)"
            )));
        }
        days.push(day);
    }
    if let Some(unit) = recurrence {
        if unit != "weekly" && !weekdays.trim().is_empty() {
            return Err(WireError::validation(
                "weekdays applies only to weekly recurrence",
            ));
        }
    }
    Ok(days)
}

// ── Row + JSON ─────────────────────────────────────────────────────────────

struct EventRow {
    id: i64,
    uuid: Option<String>,
    title: String,
    description: Option<String>,
    start_at: String,
    end_at: Option<String>,
    all_day: bool,
    color: Option<String>,
    recurrence: Option<String>,
    interval: i64,
    weekdays: Option<String>,
    until: Option<String>,
    notify_at: Option<String>,
    notified_at: Option<String>,
    is_deleted: bool,
    deleted_at: Option<String>,
    created_at: String,
    updated_at: String,
}

const EVENT_COLS: &str = "id, uuid, title, description, start_at, end_at, all_day, color, \
     recurrence, interval, weekdays, until, notify_at, notified_at, is_deleted, deleted_at, \
     created_at, updated_at";

fn read_event(row: &rusqlite::Row<'_>) -> rusqlite::Result<EventRow> {
    Ok(EventRow {
        id: row.get(0)?,
        uuid: row.get(1)?,
        title: row.get(2)?,
        description: row.get(3)?,
        start_at: row.get(4)?,
        end_at: row.get(5)?,
        all_day: row.get::<_, i64>(6)? != 0,
        color: row.get(7)?,
        recurrence: row.get(8)?,
        interval: row.get(9)?,
        weekdays: row.get(10)?,
        until: row.get(11)?,
        notify_at: row.get(12)?,
        notified_at: row.get(13)?,
        is_deleted: row.get::<_, i64>(14)? != 0,
        deleted_at: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

fn get_event_row(
    conn: &Connection,
    id: i64,
    include_deleted: bool,
) -> Result<Option<EventRow>, WireError> {
    let cond = if include_deleted {
        ""
    } else {
        " AND is_deleted = 0"
    };
    conn.query_row(
        &format!("SELECT {EVENT_COLS} FROM events WHERE id = ?1{cond}"),
        [id],
        read_event,
    )
    .map(Some)
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        other => Err(other),
    })
    .map_err(WireError::from)
}

fn event_json(e: &EventRow) -> Value {
    json!({
        "id": e.id,
        "uuid": e.uuid,
        "title": e.title,
        "description": e.description,
        "start_at": e.start_at,
        "end_at": e.end_at,
        "all_day": e.all_day,
        "color": e.color,
        "recurrence": e.recurrence,
        "interval": e.interval,
        "weekdays": e.weekdays,
        "until": e.until,
        "notify_at": e.notify_at,
        "notified_at": e.notified_at,
        "is_deleted": e.is_deleted,
        "deleted_at": e.deleted_at.as_ref().map(|d| iso_ts(d)),
        "created_at": iso_ts(&e.created_at),
        "updated_at": iso_ts(&e.updated_at),
    })
}

// ── Recurrence expansion — the port of EventService.expand_occurrences ────

pub struct ExpansionEvent {
    pub id: i64,
    pub title: String,
    pub color: Option<String>,
    pub all_day: bool,
    pub start: chrono::NaiveDateTime,
    pub end: Option<chrono::NaiveDateTime>,
    pub recurrence: Option<String>,
    pub interval: i64,
    pub weekdays: Option<String>,
    pub until: Option<NaiveDate>,
}

#[derive(Debug, PartialEq)]
pub struct Occurrence {
    pub event_id: i64,
    pub start: chrono::NaiveDateTime,
    pub end: Option<chrono::NaiveDateTime>,
}

/// Materialise the event's occurrences starting inside [window_start,
/// window_end). Mirrors the desktop branch-for-branch, including the direct
/// window jumps (a far-past DTSTART must not burn the iteration budget) and
/// the missing-day skip rule (Jan 31 → no Feb 28 drift; Feb 29 skips
/// non-leap years).
pub fn expand_occurrences(
    event: &ExpansionEvent,
    window_start: chrono::NaiveDateTime,
    window_end: chrono::NaiveDateTime,
) -> Vec<Occurrence> {
    let duration = event
        .end
        .map(|end| end - event.start)
        .unwrap_or_else(Duration::zero);
    let until_dt = event.until.map(|d| d.and_time(end_of_day()));

    let occ = |start: chrono::NaiveDateTime| Occurrence {
        event_id: event.id,
        start,
        end: if duration > Duration::zero() {
            Some(start + duration)
        } else {
            None
        },
    };

    let start = event.start;

    if event.recurrence.is_none() {
        if window_start <= start && start < window_end {
            return vec![occ(start)];
        }
        return Vec::new();
    }

    let interval = event.interval.max(1);
    let mut out: Vec<Occurrence> = Vec::new();

    let within = |candidate: chrono::NaiveDateTime| -> bool {
        // RFC 5545: no occurrence precedes DTSTART.
        candidate >= start
            && window_start <= candidate
            && candidate < window_end
            && until_dt.map(|u| candidate <= u).unwrap_or(true)
    };

    let mut iterations: u32 = 0;
    let mut budget = || {
        iterations += 1;
        iterations <= MAX_SERIES_ITERATIONS
    };

    match event.recurrence.as_deref() {
        Some("daily") => {
            let step = Duration::days(interval);
            let mut candidate = start;
            if candidate < window_start {
                // Direct jump to the window instead of stepping across years.
                let jumps = ((window_start - candidate).num_seconds() + step.num_seconds() - 1)
                    / step.num_seconds();
                candidate += step * jumps.max(0) as i32;
            }
            while candidate < window_end && budget() {
                if within(candidate) {
                    out.push(occ(candidate));
                }
                candidate += step;
            }
        }
        Some("weekly") => {
            let mut weekdays: Vec<u32> = event
                .weekdays
                .as_deref()
                .map(|w| {
                    w.split(',')
                        .filter_map(|t| t.trim().parse().ok())
                        .filter(|d| *d <= 6)
                        .collect()
                })
                .unwrap_or_default();
            if weekdays.is_empty() {
                weekdays = vec![start.weekday().num_days_from_monday()];
            }
            weekdays.sort_unstable();
            weekdays.dedup();
            // Anchor the week grid on the series' start week (Monday-based).
            let anchor_monday =
                (start - Duration::days(start.weekday().num_days_from_monday() as i64)).date();
            let mut week = anchor_monday.max(
                (window_start
                    - Duration::days(window_start.weekday().num_days_from_monday() as i64))
                .date(),
            );
            while week <= window_end.date() && budget() {
                if (week - anchor_monday).num_weeks() % interval == 0 {
                    for wd in &weekdays {
                        let day_occ = week
                            .checked_add_signed(Duration::days(*wd as i64))
                            .map(|d| d.and_time(start.time()));
                        if let Some(day_occ) = day_occ {
                            if within(day_occ) {
                                out.push(occ(day_occ));
                            }
                        }
                    }
                }
                week += Duration::weeks(1);
            }
        }
        Some("monthly") => {
            // Same day-of-month; months lacking the day are skipped, not
            // clamped. Jump straight to the window's month.
            let months_to_window = (window_start.year() - start.year()) as i64 * 12
                + (window_start.month() as i64 - start.month() as i64);
            let mut months_from_anchor = if months_to_window > 0 {
                (months_to_window + interval - 1) / interval * interval
            } else {
                0
            };
            while budget() {
                let year =
                    start.year() + ((start.month() as i64 - 1) + months_from_anchor) as i32 / 12;
                let month = (((start.month() as i64 - 1) + months_from_anchor) % 12 + 1) as u32;
                if NaiveDate::from_ymd_opt(year, month, 1) > Some(window_end.date()) {
                    break;
                }
                if start.day() <= days_in_month(year, month) {
                    if let Some(day_occ) = NaiveDate::from_ymd_opt(year, month, start.day())
                        .map(|d| d.and_time(start.time()))
                    {
                        if within(day_occ) {
                            out.push(occ(day_occ));
                        }
                    }
                }
                months_from_anchor += interval;
            }
        }
        Some("yearly") => {
            let years_to_window = (window_start.year() - start.year()) as i64;
            let mut year = if years_to_window > 0 {
                start.year() as i64 + (years_to_window + interval - 1) / interval * interval
            } else {
                start.year() as i64
            };
            while year <= window_end.year() as i64 && budget() {
                // Feb 29 in a non-leap year — skip, don't clamp.
                if let Some(day_occ) =
                    NaiveDate::from_ymd_opt(year as i32, start.month(), start.day())
                        .map(|d| d.and_time(start.time()))
                {
                    if within(day_occ) {
                        out.push(occ(day_occ));
                    }
                }
                year += interval;
            }
        }
        _ => {
            // Unknown recurrence treated as one-shot (the desktop's rule).
            if window_start <= start && start < window_end {
                return vec![occ(start)];
            }
            return Vec::new();
        }
    }
    out
}

fn end_of_day() -> NaiveTime {
    NaiveTime::from_hms_opt(23, 59, 59).expect("23:59:59 is valid")
}

fn days_in_month(year: i32, month: u32) -> u32 {
    let (next_y, next_m) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let first_next = NaiveDate::from_ymd_opt(next_y, next_m, 1).expect("valid first of month");
    let first_this = NaiveDate::from_ymd_opt(year, month, 1).expect("valid first of month");
    (first_next - first_this).num_days() as u32
}

// ── Commands ───────────────────────────────────────────────────────────────

pub fn list(store: &Store, args: &Value) -> CmdResult {
    let from = normalize_dt(arg_str(args, "from")?.trim(), "from")?;
    let to = normalize_dt(arg_str(args, "to")?.trim(), "to")?;
    let (ws, we) = (
        stored_dt(&from).ok_or_else(|| WireError::validation("from is not a datetime"))?,
        stored_dt(&to).ok_or_else(|| WireError::validation("to is not a datetime"))?,
    );
    if we <= ws {
        return Err(WireError::validation("to must be after from"));
    }
    let conn = store.conn();
    // The desktop's DB prefilter: series that COULD overlap the window (a
    // series starting before the window still fires inside it).
    let mut stmt = conn
        .prepare(
            "SELECT id, title, color, all_day, start_at, end_at, recurrence, interval, \
             weekdays, until FROM events \
             WHERE is_deleted = 0 AND start_at < ?1 \
             AND (until IS NULL OR until >= ?2) ORDER BY start_at",
        )
        .map_err(WireError::from)?;
    let events: Vec<ExpansionEvent> = stmt
        .query_map(
            rusqlite::params![
                we.format("%Y-%m-%dT%H:%M:%S").to_string(),
                ws.format("%Y-%m-%d").to_string()
            ],
            |row| {
                Ok(ExpansionEvent {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    color: row.get(2)?,
                    all_day: row.get::<_, i64>(3)? != 0,
                    start: chrono::NaiveDateTime::parse_from_str(
                        &row.get::<_, String>(4)?.replace(' ', "T"),
                        "%Y-%m-%dT%H:%M:%S",
                    )
                    .unwrap_or_default(),
                    end: row.get::<_, Option<String>>(5)?.and_then(|s| {
                        chrono::NaiveDateTime::parse_from_str(
                            &s.replace(' ', "T"),
                            "%Y-%m-%dT%H:%M:%S",
                        )
                        .ok()
                    }),
                    recurrence: row.get(6)?,
                    interval: row.get(7)?,
                    weekdays: row.get(8)?,
                    until: row
                        .get::<_, Option<String>>(9)?
                        .and_then(|s| NaiveDate::parse_from_str(&s, "%Y-%m-%d").ok()),
                })
            },
        )
        .map_err(WireError::from)?
        .filter_map(Result::ok)
        .collect();
    let mut occurrences: Vec<Occurrence> = Vec::new();
    for ev in &events {
        occurrences.extend(expand_occurrences(ev, ws, we));
    }
    occurrences.sort_by_key(|o| o.start);
    let items: Vec<Value> = occurrences
        .into_iter()
        .map(|o| {
            let ev = events.iter().find(|e| e.id == o.event_id);
            json!({
                "event_id": o.event_id,
                "title": ev.map(|e| e.title.clone()).unwrap_or_default(),
                "color": ev.and_then(|e| e.color.clone()),
                "all_day": ev.map(|e| e.all_day).unwrap_or(false),
                "occurrence_start": o.start.format("%Y-%m-%dT%H:%M:%S").to_string(),
                "occurrence_end": o.end
                    .map(|e| e.format("%Y-%m-%dT%H:%M:%S").to_string()),
            })
        })
        .collect();
    Ok(Value::Array(items))
}

pub fn get(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let conn = store.conn();
    match get_event_row(&conn, id, true)? {
        // Desktop get(include_deleted=True): soft-deleted rows are readable.
        None => Err(WireError::not_found(format!("Event {id} not found"))),
        Some(e) => Ok(event_json(&e)),
    }
}

pub fn create(store: &Store, args: &Value) -> CmdResult {
    let payload = arg_payload(args)?;
    let title = match payload.get("title") {
        Some(Value::String(s)) if !s.trim().is_empty() => {
            if s.chars().count() > TITLE_MAX_CHARS {
                return Err(WireError::validation("title exceeds 255 characters"));
            }
            s.clone()
        }
        _ => return Err(WireError::validation("title is required")),
    };
    let description = opt_len(
        payload.get("description"),
        "description",
        DESCRIPTION_MAX_CHARS,
    )?;
    let start_at = parse_dt(
        Some(payload.get("start_at").unwrap_or(&Value::Null)),
        "start_at",
    )?
    .ok_or_else(|| WireError::validation("start_at is required"))?;
    let end_at = parse_dt(payload.get("end_at"), "end_at")?;
    let all_day = payload
        .get("all_day")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let color = opt_len(payload.get("color"), "color", COLOR_MAX_CHARS)?;
    let recurrence = match payload.get("recurrence") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            valid_recurrence(s)?;
            Some(s.clone())
        }
        Some(_) => return Err(WireError::validation("recurrence must be a string")),
    };
    let interval = payload.get("interval").and_then(Value::as_i64).unwrap_or(1);
    if !(1..=1000).contains(&interval) {
        return Err(WireError::validation("interval must be 1-1000"));
    }
    let weekdays = opt_len(payload.get("weekdays"), "weekdays", WEEKDAYS_MAX_CHARS)?;
    let until = match payload.get("until") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            let d = parse_date(s, "until")?;
            Some(d.format("%Y-%m-%d").to_string())
        }
        Some(_) => return Err(WireError::validation("until must be a YYYY-MM-DD date")),
    };
    let notify_at = parse_dt(payload.get("notify_at"), "notify_at")?;
    // Shape rules (the desktop's EventCreate validator).
    if let Some(end) = &end_at {
        if end.as_str() < start_at.as_str() {
            return Err(WireError::validation("end_at must not be before start_at"));
        }
    }
    if recurrence.is_none() && (weekdays.is_some() || until.is_some()) {
        return Err(WireError::validation(
            "weekdays/until require recurrence to be set",
        ));
    }
    if let Some(w) = &weekdays {
        valid_weekdays(w, recurrence.as_deref())?;
    }

    let mut guard = store.conn();
    // The insert and its outbox op commit atomically — a crash between them
    // could not leave a saved event with no queued push.
    let tx = guard.transaction().map_err(WireError::from)?;
    tx.execute(
        "INSERT INTO events (uuid, title, description, start_at, end_at, all_day, color, \
         recurrence, interval, weekdays, until, notify_at) \
         VALUES (lower(hex(randomblob(16))), ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        rusqlite::params![
            title,
            description,
            start_at,
            end_at,
            all_day as i64,
            color,
            recurrence,
            interval,
            weekdays,
            until,
            notify_at
        ],
    )
    .map_err(WireError::from)?;
    let id = tx.last_insert_rowid();
    // Sync outbox (C5): events push with the Phase F field groups.
    enqueue_event_outbox(&tx, id, "create", "", None)?;
    tx.commit().map_err(WireError::from)?;
    {
        let conn: &Connection = &guard;
        match get_event_row(conn, id, false)? {
            None => Err(WireError::internal("created event not readable")),
            Some(e) => Ok(event_json(&e)),
        }
    }
}

/// Update — PATCH null-vs-absent: non-nullable fields take
/// present-and-non-null; nullable fields distinguish absent (leave) from
/// explicit null (clear), exactly like the desktop's model_fields_set gate.
pub fn update(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let payload = arg_payload(args)?;

    let title = match payload.get("title") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            if s.chars().count() > TITLE_MAX_CHARS {
                return Err(WireError::validation("title exceeds 255 characters"));
            }
            Some(s.clone())
        }
        Some(_) => return Err(WireError::validation("title must be a string")),
    };
    let description = match payload.get("description") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => {
            if s.chars().count() > DESCRIPTION_MAX_CHARS {
                return Err(WireError::validation(
                    "description exceeds 100,000 characters",
                ));
            }
            Some(Some(s.clone()))
        }
        Some(_) => {
            return Err(WireError::validation(
                "description must be a string or null",
            ))
        }
    };
    let start_at = parse_dt(payload.get("start_at"), "start_at")?;
    let end_at = patch_dt(payload.get("end_at"), "end_at")?;
    let all_day = payload.get("all_day").and_then(Value::as_bool);
    let color = match payload.get("color") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => {
            if s.chars().count() > COLOR_MAX_CHARS {
                return Err(WireError::validation("color exceeds 20 characters"));
            }
            Some(Some(s.clone()))
        }
        Some(_) => return Err(WireError::validation("color must be a string or null")),
    };
    let recurrence = match payload.get("recurrence") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => {
            valid_recurrence(s)?;
            Some(Some(s.clone()))
        }
        Some(_) => return Err(WireError::validation("recurrence must be a string or null")),
    };
    let interval = payload.get("interval").and_then(Value::as_i64);
    if let Some(i) = interval {
        if !(1..=1000).contains(&i) {
            return Err(WireError::validation("interval must be 1-1000"));
        }
    }
    let weekdays = match payload.get("weekdays") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => {
            if s.chars().count() > WEEKDAYS_MAX_CHARS {
                return Err(WireError::validation("weekdays exceeds 13 characters"));
            }
            Some(Some(s.clone()))
        }
        Some(_) => return Err(WireError::validation("weekdays must be a string or null")),
    };
    let until = match payload.get("until") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => {
            let d = parse_date(s, "until")?;
            Some(Some(d.format("%Y-%m-%d").to_string()))
        }
        Some(_) => return Err(WireError::validation("until must be a date or null")),
    };
    let notify_at = patch_dt(payload.get("notify_at"), "notify_at")?;
    if let Some(Some(w)) = &weekdays {
        // Weekday token validation regardless of the current recurrence.
        valid_weekdays(w, None)?;
    }

    let mut guard = store.conn();
    // The reads, writes and outbox ops commit atomically.
    let tx = guard.transaction().map_err(WireError::from)?;
    let conn: &Connection = &tx;
    let existing = get_event_row(conn, id, true)?
        .ok_or_else(|| WireError::not_found(format!("Event {id} not found")))?;
    let base_updated_at: Option<String> = Some(existing.updated_at.clone());

    // Effective values for the shape checks.
    let eff_start = start_at
        .clone()
        .unwrap_or_else(|| existing.start_at.clone());
    let eff_end = match (&end_at, &existing.end_at) {
        (Some(v), _) => v.clone(),
        (None, cur) => cur.clone(),
    };
    if let Some(end) = &eff_end {
        if end.as_str() < eff_start.as_str() {
            return Err(WireError::validation("end_at must not be before start_at"));
        }
    }
    let eff_recurrence = match (&recurrence, &existing.recurrence) {
        (Some(Some(v)), _) => Some(v.clone()),
        (Some(None), _) => None,
        (None, cur) => cur.clone(),
    };
    let eff_weekdays = match (&weekdays, &existing.weekdays) {
        (Some(v), _) => v.clone(),
        (None, cur) => cur.clone(),
    };
    let eff_until = match (&until, &existing.until) {
        (Some(v), _) => v.clone(),
        (None, cur) => cur.clone(),
    };
    if eff_recurrence.is_none() && (eff_weekdays.is_some() || eff_until.is_some()) {
        return Err(WireError::validation(
            "weekdays/until require recurrence to be set",
        ));
    }
    if let Some(w) = &eff_weekdays {
        valid_weekdays(w, eff_recurrence.as_deref())?;
    }

    // Touched field groups for the outbox.
    let mut content = serde_json::Map::new();
    if let Some(d) = &description {
        content.insert("description".into(), json!(d));
    }
    let mut meta = serde_json::Map::new();
    if title.is_some()
        || start_at.is_some()
        || end_at.is_some()
        || all_day.is_some()
        || color.is_some()
        || recurrence.is_some()
        || interval.is_some()
        || weekdays.is_some()
        || until.is_some()
        || notify_at.is_some()
    {
        if let Some(t) = &title {
            meta.insert("title".into(), json!(t));
        }
        if let Some(s) = &start_at {
            meta.insert("start_at".into(), json!(s));
        }
        if let Some(e) = &end_at {
            meta.insert("end_at".into(), json!(e));
        }
        if let Some(a) = all_day {
            meta.insert("all_day".into(), json!(a));
        }
        if let Some(c) = &color {
            meta.insert("color".into(), json!(c));
        }
        if let Some(r) = &recurrence {
            meta.insert("recurrence".into(), json!(r));
        }
        if let Some(i) = interval {
            meta.insert("interval".into(), json!(i));
        }
        if let Some(w) = &weekdays {
            meta.insert("weekdays".into(), json!(w));
        }
        if let Some(u) = &until {
            meta.insert("until".into(), json!(u));
        }
        if let Some(n) = &notify_at {
            meta.insert("notify_at".into(), json!(n));
        }
    }

    // Values-identical patches are no-ops: compare the effective values
    // against the row we read (an identical write bumping updated_at would
    // mask a newer desktop edit the same way an empty patch did).
    let changed = title
        .as_deref()
        .is_some_and(|t| t != existing.title.as_str())
        || description
            .as_ref()
            .is_some_and(|d| d.as_deref() != existing.description.as_deref())
        || start_at
            .as_deref()
            .is_some_and(|t| t != existing.start_at.as_str())
        || end_at
            .as_ref()
            .is_some_and(|e| e.as_deref() != existing.end_at.as_deref())
        || all_day.is_some_and(|a| a != existing.all_day)
        || color
            .as_ref()
            .is_some_and(|c| c.as_deref() != existing.color.as_deref())
        || recurrence
            .as_ref()
            .is_some_and(|r| r.as_deref() != existing.recurrence.as_deref())
        || interval.is_some_and(|i| i != existing.interval)
        || weekdays
            .as_ref()
            .is_some_and(|w| w.as_deref() != existing.weekdays.as_deref())
        || until
            .as_ref()
            .is_some_and(|u| u.as_deref() != existing.until.as_deref())
        || notify_at
            .as_ref()
            .is_some_and(|n| n.as_deref() != existing.notify_at.as_deref());
    let touched = changed && (!content.is_empty() || !meta.is_empty());
    if touched {
        conn.execute(
            "UPDATE events SET updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
            [id],
        )
        .map_err(WireError::from)?;
    }
    if let Some(t) = &title {
        set_str(conn, id, "title", t)?;
    }
    if let Some(d) = &description {
        set_opt_str(conn, id, "description", d)?;
    }
    if let Some(s) = &start_at {
        set_str(conn, id, "start_at", s)?;
    }
    if let Some(e) = &end_at {
        set_opt_str(conn, id, "end_at", e)?;
    }
    if let Some(a) = all_day {
        conn.execute(
            "UPDATE events SET all_day = ?1 WHERE id = ?2",
            rusqlite::params![a as i64, id],
        )
        .map_err(WireError::from)?;
    }
    if let Some(c) = &color {
        set_opt_str(conn, id, "color", c)?;
    }
    if let Some(r) = &recurrence {
        set_opt_str(conn, id, "recurrence", r)?;
    }
    if let Some(i) = interval {
        conn.execute(
            "UPDATE events SET interval = ?1 WHERE id = ?2",
            rusqlite::params![i, id],
        )
        .map_err(WireError::from)?;
    }
    if let Some(w) = &weekdays {
        set_opt_str(conn, id, "weekdays", w)?;
    }
    if let Some(u) = &until {
        set_opt_str(conn, id, "until", u)?;
    }
    if let Some(n) = &notify_at {
        set_opt_str(conn, id, "notify_at", n)?;
        // A moved reminder fires again: clear the delivery stamp whenever
        // notify_at changes (the desktop's stale-stamp rule).
        conn.execute(
            "UPDATE events SET notified_at = NULL WHERE id = ?1 AND notify_at IS NOT ?2",
            rusqlite::params![id, n],
        )
        .map_err(WireError::from)?;
    }
    if !content.is_empty() {
        enqueue_event_outbox(&tx, id, "update", "content", base_updated_at.as_deref())?;
    }
    if !meta.is_empty() {
        enqueue_event_outbox(&tx, id, "update", "meta", base_updated_at.as_deref())?;
    }
    tx.commit().map_err(WireError::from)?;
    {
        let conn: &Connection = &guard;
        match get_event_row(conn, id, true)? {
            None => Err(WireError::internal("updated event not readable")),
            Some(e) => Ok(event_json(&e)),
        }
    }
}

/// update's datetime PATCH: absent → leave; null → clear; string → set.
fn patch_dt(v: Option<&Value>, field: &str) -> Result<Option<Option<String>>, WireError> {
    match v {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(Value::String(s)) => Ok(Some(Some(normalize_dt(s, field)?))),
        Some(_) => Err(WireError::validation(format!(
            "{field} must be a datetime or null"
        ))),
    }
}

fn opt_len(v: Option<&Value>, field: &str, max: usize) -> Result<Option<String>, WireError> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            if s.chars().count() > max {
                return Err(WireError::validation(format!(
                    "{field} exceeds {max} characters"
                )));
            }
            Ok(Some(s.clone()))
        }
        Some(_) => Err(WireError::validation(format!("{field} must be a string"))),
    }
}

fn set_str(conn: &Connection, id: i64, col: &str, v: &str) -> Result<(), WireError> {
    conn.execute(
        &format!("UPDATE events SET {col} = ?1 WHERE id = ?2"),
        rusqlite::params![v, id],
    )
    .map_err(WireError::from)?;
    Ok(())
}

fn set_opt_str(conn: &Connection, id: i64, col: &str, v: &Option<String>) -> Result<(), WireError> {
    conn.execute(
        &format!("UPDATE events SET {col} = ?1 WHERE id = ?2"),
        rusqlite::params![v, id],
    )
    .map_err(WireError::from)?;
    Ok(())
}

pub fn delete(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let mut guard = store.conn();
    let base: Option<String> = {
        let conn: &Connection = &guard;
        get_event_row(conn, id, false)?
            .map(|e| Some(e.updated_at))
            .ok_or_else(|| WireError::not_found(format!("Event {id} not found")))?
    };
    let tx = guard.transaction().map_err(WireError::from)?;
    tx.execute(
        "UPDATE events SET is_deleted = 1, deleted_at = CURRENT_TIMESTAMP, \
         updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
        [id],
    )
    .map_err(WireError::from)?;
    enqueue_event_outbox(&tx, id, "update", "flags", base.as_deref())?;
    tx.commit().map_err(WireError::from)?;
    Ok(Value::Null)
}

pub fn restore(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let mut guard = store.conn();
    let base: Option<String> = {
        let conn: &Connection = &guard;
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM events WHERE id = ?1)",
                [id],
                |r| r.get(0),
            )
            .map_err(WireError::from)?;
        if !exists {
            return Err(WireError::not_found(format!("Event {id} not found")));
        }
        conn.query_row("SELECT updated_at FROM events WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .ok()
    };
    let tx = guard.transaction().map_err(WireError::from)?;
    tx.execute(
        "UPDATE events SET is_deleted = 0, deleted_at = NULL, updated_at = CURRENT_TIMESTAMP \
         WHERE id = ?1",
        [id],
    )
    .map_err(WireError::from)?;
    enqueue_event_outbox(&tx, id, "update", "flags", base.as_deref())?;
    tx.commit().map_err(WireError::from)?;
    {
        let conn: &Connection = &guard;
        match get_event_row(conn, id, false)? {
            None => Err(WireError::internal("restored event not readable")),
            Some(e) => Ok(event_json(&e)),
        }
    }
}

pub fn trash(store: &Store, _args: &Value) -> CmdResult {
    let conn = store.conn();
    let mut stmt = conn
        .prepare(
            "SELECT id FROM events WHERE is_deleted = 1 \
             ORDER BY deleted_at DESC, id DESC LIMIT ?1",
        )
        .map_err(WireError::from)?;
    let ids: Vec<i64> = stmt
        .query_map([TRASH_LIST_CAP], |r| r.get(0))
        .map_err(WireError::from)?
        .filter_map(Result::ok)
        .collect();
    let items: Vec<Value> = ids
        .iter()
        .filter_map(|id| get_event_row(&conn, *id, true).ok().flatten())
        .map(|e| event_json(&e))
        .collect();
    Ok(Value::Array(items))
}

// ── Sync outbox (Phase F field groups; the desktop's push extension) ──────

fn enqueue_event_outbox(
    conn: &Connection,
    id: i64,
    op: &str,
    field_group: &str,
    base_updated_at: Option<&str>,
) -> Result<(), WireError> {
    let data = if op == "create" {
        conn.query_row(
            "SELECT title, description, start_at, end_at, all_day, color, recurrence, \
             interval, weekdays, until, notify_at, is_deleted FROM events WHERE id = ?1",
            [id],
            |r| {
                Ok(json!({
                    "title": r.get::<_, String>(0)?,
                    "description": r.get::<_, Option<String>>(1)?,
                    "start_at": r.get::<_, String>(2)?,
                    "end_at": r.get::<_, Option<String>>(3)?,
                    "all_day": r.get::<_, i64>(4)? != 0,
                    "color": r.get::<_, Option<String>>(5)?,
                    "recurrence": r.get::<_, Option<String>>(6)?,
                    "interval": r.get::<_, i64>(7)?,
                    "weekdays": r.get::<_, Option<String>>(8)?,
                    "until": r.get::<_, Option<String>>(9)?,
                    "notify_at": r.get::<_, Option<String>>(10)?,
                    "is_deleted": r.get::<_, i64>(11)? != 0,
                }))
            },
        )
        .map_err(WireError::from)?
    } else {
        // Group-scoped data rebuilt from the CURRENT row (post-write).
        conn.query_row(
            "SELECT title, description, start_at, end_at, all_day, color, recurrence, \
             interval, weekdays, until, notify_at, is_deleted, deleted_at FROM events WHERE id = ?1",
            [id],
            |r| {
                Ok(if field_group == "content" {
                    json!({ "description": r.get::<_, Option<String>>(1)? })
                } else if field_group == "meta" {
                    json!({
                        "title": r.get::<_, String>(0)?,
                        "start_at": r.get::<_, String>(2)?,
                        "end_at": r.get::<_, Option<String>>(3)?,
                        "all_day": r.get::<_, i64>(4)? != 0,
                        "color": r.get::<_, Option<String>>(5)?,
                        "recurrence": r.get::<_, Option<String>>(6)?,
                        "interval": r.get::<_, i64>(7)?,
                        "weekdays": r.get::<_, Option<String>>(8)?,
                        "until": r.get::<_, Option<String>>(9)?,
                        "notify_at": r.get::<_, Option<String>>(10)?,
                    })
                } else {
                    json!({
                        "is_deleted": r.get::<_, i64>(11)? != 0,
                        "deleted_at": r.get::<_, Option<String>>(12)?,
                    })
                })
            },
        )
        .map_err(WireError::from)?
    };
    crate::sync::push::enqueue_outbox(conn, "events", id, op, field_group, base_updated_at, &data)
}
