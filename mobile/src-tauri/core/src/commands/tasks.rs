//! Task commands — the Tasks tab (tree + Kanban) against the on-device store.
//!
//! Shapes mirror `schemas/task.py` TaskResponse (the client assembles the
//! tree). Semantics ported from `services/task_service.py`: soft delete
//! takes the whole subtree, restore brings it back without resurrecting
//! sibling branches deleted separately, `completed_at` is service-managed on
//! status transitions, batch reorder is all-or-nothing with cycle checking,
//! and reparenting refuses a move into the task's own descendant chain.

use rusqlite::Connection;
use serde_json::{json, Value};

use super::{arg_i64, arg_opt_i64, arg_payload};
use crate::error::{CmdResult, WireError};
use crate::util::iso_ts;
use crate::Store;

const TASK_STATUSES: [&str; 3] = ["todo", "in_progress", "done"];
const TASK_PRIORITIES: [&str; 4] = ["low", "normal", "high", "highest"];
const TITLE_MAX_CHARS: usize = 255;
const NOTES_MAX_CHARS: usize = 100_000;

struct TaskRow {
    id: i64,
    uuid: Option<String>,
    title: String,
    notes: Option<String>,
    status: String,
    priority: String,
    start_date: Option<String>,
    due_date: Option<String>,
    completed_at: Option<String>,
    progress: Option<i64>,
    parent_id: Option<i64>,
    position: f64,
    linked_entity_type: Option<String>,
    linked_entity_id: Option<i64>,
    is_deleted: bool,
    deleted_at: Option<String>,
    created_at: String,
    updated_at: String,
}

fn read_task(row: &rusqlite::Row<'_>) -> rusqlite::Result<TaskRow> {
    Ok(TaskRow {
        id: row.get(0)?,
        uuid: row.get(1)?,
        title: row.get(2)?,
        notes: row.get(3)?,
        status: row.get(4)?,
        priority: row.get(5)?,
        start_date: row.get(6)?,
        due_date: row.get(7)?,
        completed_at: row.get(8)?,
        progress: row.get(9)?,
        parent_id: row.get(10)?,
        position: row.get(11)?,
        linked_entity_type: row.get(12)?,
        linked_entity_id: row.get(13)?,
        is_deleted: row.get(14)?,
        deleted_at: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

const TASK_COLS: &str = "id, uuid, title, notes, status, priority, start_date, due_date, \
     completed_at, progress, parent_id, position, linked_entity_type, linked_entity_id, \
     is_deleted, deleted_at, created_at, updated_at";

fn task_json(t: &TaskRow) -> Value {
    json!({
        "id": t.id,
        "uuid": t.uuid,
        "title": t.title,
        "notes": t.notes,
        "status": t.status,
        "priority": t.priority,
        "start_date": t.start_date.as_deref().map(iso_ts),
        "due_date": t.due_date.as_deref().map(iso_ts),
        "completed_at": t.completed_at.as_deref().map(iso_ts),
        "progress": t.progress,
        "parent_id": t.parent_id,
        "position": t.position,
        "linked_entity_type": t.linked_entity_type,
        "linked_entity_id": t.linked_entity_id,
        "is_deleted": t.is_deleted,
        "deleted_at": t.deleted_at.as_deref().map(iso_ts),
        "created_at": iso_ts(&t.created_at),
        "updated_at": iso_ts(&t.updated_at),
    })
}

fn get_task_row(
    conn: &Connection,
    id: i64,
    include_deleted: bool,
) -> Result<Option<TaskRow>, WireError> {
    let cond = if include_deleted {
        ""
    } else {
        " AND is_deleted = 0"
    };
    conn.query_row(
        &format!("SELECT {TASK_COLS} FROM tasks WHERE id = ?1{cond}"),
        [id],
        read_task,
    )
    .map(Some)
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        other => Err(WireError::from(other)),
    })
}

/// The subtree under `id` (inclusive), via a recursive walk.
fn subtree_ids(conn: &Connection, id: i64) -> Result<Vec<i64>, WireError> {
    let mut all = vec![id];
    let mut frontier = vec![id];
    while !frontier.is_empty() {
        let placeholders = frontier
            .iter()
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join(",");
        let mut stmt = conn
            .prepare(&format!(
                "SELECT id FROM tasks WHERE parent_id IN ({placeholders})"
            ))
            .map_err(WireError::from)?;
        let children: Vec<i64> = stmt
            .query_map([], |r| r.get(0))
            .map_err(WireError::from)?
            .filter_map(Result::ok)
            .collect();
        frontier = children
            .into_iter()
            .filter(|c| !all.contains(c))
            .collect::<Vec<_>>();
        all.extend(frontier.iter().copied());
    }
    Ok(all)
}

/// True if `candidate` is `id` or a descendant of it.
fn in_subtree(conn: &Connection, id: i64, candidate: i64) -> Result<bool, WireError> {
    Ok(subtree_ids(conn, id)?.contains(&candidate))
}

/// Status transition sets/clears completed_at (service-managed, never sent).
fn apply_status(conn: &Connection, id: i64, status: &str) -> Result<(), WireError> {
    if status == "done" {
        let has: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM tasks WHERE id = ?1 AND completed_at IS NOT NULL)",
                [id],
                |r| r.get(0),
            )
            .map_err(WireError::from)?;
        if !has {
            conn.execute(
                "UPDATE tasks SET completed_at = CURRENT_TIMESTAMP WHERE id = ?1",
                [id],
            )
            .map_err(WireError::from)?;
        }
    } else {
        conn.execute("UPDATE tasks SET completed_at = NULL WHERE id = ?1", [id])
            .map_err(WireError::from)?;
    }
    Ok(())
}

// ── Commands ────────────────────────────────────────────────────────────────

pub fn list(store: &Store, args: &Value) -> CmdResult {
    let status = match args.get("status") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            if !TASK_STATUSES.contains(&s.as_str()) {
                return Err(WireError::validation(
                    "status must be todo|in_progress|done",
                ));
            }
            Some(s.clone())
        }
        Some(_) => return Err(WireError::validation("status must be a string")),
    };
    let include_done = args
        .get("includeDone")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let include_deleted = args
        .get("includeDeleted")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    store.with(|conn| {
        // include_deleted must actually surface trash rows: load every id
        // and let the post-filter decide (with the row fetch itself
        // including deleted rows so they are readable).
        let live_only = if include_deleted {
            ""
        } else {
            " WHERE is_deleted = 0"
        };
        let mut stmt = conn
            .prepare(&format!(
                "SELECT id FROM tasks{live_only} \
                 ORDER BY parent_id IS NULL DESC, parent_id, position, id"
            ))
            .map_err(WireError::from)?;
        let ids: Vec<i64> = stmt
            .query_map([], |r| r.get(0))
            .map_err(WireError::from)?
            .filter_map(Result::ok)
            .collect();
        let rows: Vec<TaskRow> = ids
            .iter()
            .filter_map(|id| get_task_row(conn, *id, true).ok().flatten())
            .filter(|t| {
                (include_deleted || !t.is_deleted)
                    && (include_done || t.status != "done")
                    && status.as_deref().map(|s| s == t.status).unwrap_or(true)
            })
            .collect();
        let items: Vec<Value> = rows.iter().map(task_json).collect();
        Ok(Value::Array(items))
    })
}

pub fn get(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    store.with(|conn| match get_task_row(conn, id, true)? {
        None => Err(WireError::not_found("Task not found")),
        Some(t) => Ok(task_json(&t)),
    })
}

fn valid_status(s: &str) -> Result<(), WireError> {
    if TASK_STATUSES.contains(&s) {
        Ok(())
    } else {
        Err(WireError::validation(
            "status must be todo|in_progress|done",
        ))
    }
}

fn valid_priority(s: &str) -> Result<(), WireError> {
    if TASK_PRIORITIES.contains(&s) {
        Ok(())
    } else {
        Err(WireError::validation(
            "priority must be low|normal|high|highest",
        ))
    }
}

fn parse_dt(v: Option<&Value>, field: &str) -> Result<Option<String>, WireError> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(WireError::validation(format!(
            "{field} must be an ISO datetime string"
        ))),
    }
}

pub fn create(store: &Store, args: &Value) -> CmdResult {
    let payload = arg_payload(args)?;
    let title = payload
        .get("title")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("title is required"))?;
    if title.chars().count() > TITLE_MAX_CHARS {
        return Err(WireError::validation("title exceeds 255 characters"));
    }
    let notes = match payload.get("notes") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            if s.chars().count() > NOTES_MAX_CHARS {
                return Err(WireError::validation("notes exceeds 100,000 characters"));
            }
            Some(s.clone())
        }
        Some(_) => return Err(WireError::validation("notes must be a string")),
    };
    let status = payload
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("todo")
        .to_owned();
    valid_status(&status)?;
    let priority = payload
        .get("priority")
        .and_then(Value::as_str)
        .unwrap_or("normal")
        .to_owned();
    valid_priority(&priority)?;
    let start_date = parse_dt(payload.get("start_date"), "start_date")?;
    let due_date = parse_dt(payload.get("due_date"), "due_date")?;
    let progress = payload.get("progress").and_then(Value::as_i64);
    if let Some(p) = progress {
        if !(0..=100).contains(&p) {
            return Err(WireError::validation("progress must be 0-100"));
        }
    }
    let parent_id = arg_opt_i64(payload, "parent_id")?;
    let linked_type = match payload.get("linked_entity_type") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(_) => return Err(WireError::validation("linked_entity_type must be a string")),
    };
    let linked_id = arg_opt_i64(payload, "linked_entity_id")?;
    if (linked_type.is_none()) != (linked_id.is_none()) {
        return Err(WireError::validation(
            "linked_entity_type and linked_entity_id must be set together",
        ));
    }

    let mut guard = store.conn();
    let tx = guard.transaction().map_err(WireError::from)?;
    {
        let conn: &Connection = &tx;
        if let Some(p) = parent_id {
            if get_task_row(conn, p, false)?.is_none() {
                return Err(WireError::not_found("Parent task not found"));
            }
        }
        // Append at the end of the sibling list.
        let next: f64 = match parent_id {
            Some(p) => conn
                .query_row(
                    "SELECT COALESCE(MAX(position), -1.0) + 1.0 FROM tasks WHERE parent_id = ?1",
                    [p],
                    |r| r.get(0),
                )
                .unwrap_or(0.0),
            None => conn
                .query_row(
                    "SELECT COALESCE(MAX(position), -1.0) + 1.0 FROM tasks WHERE parent_id IS NULL",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0.0),
        };
        conn.execute(
            "INSERT INTO tasks (uuid, title, notes, status, priority, start_date, due_date, \
             progress, parent_id, position, linked_entity_type, linked_entity_id) \
             VALUES (lower(hex(randomblob(16))), ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            rusqlite::params![
                title,
                notes,
                status,
                priority,
                start_date,
                due_date,
                progress,
                parent_id,
                next,
                linked_type,
                linked_id
            ],
        )
        .map_err(WireError::from)?;
        let id = tx.last_insert_rowid();
        apply_status(&tx, id, &status)?;
        // Sync outbox: the create carries the full wire shape (uuid-FKs).
        enqueue_task_outbox(&tx, id, "create", "", None)?;
        tx.commit().map_err(WireError::from)?;
        {
            let conn: &Connection = &guard;
            match get_task_row(conn, id, false)? {
                None => Err(WireError::internal("created task not readable")),
                Some(t) => Ok(task_json(&t)),
            }
        }
    }
}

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
    let notes = match payload.get("notes") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => {
            if s.chars().count() > NOTES_MAX_CHARS {
                return Err(WireError::validation("notes exceeds 100,000 characters"));
            }
            Some(Some(s.clone()))
        }
        Some(_) => return Err(WireError::validation("notes must be a string or null")),
    };
    let status = match payload.get("status") {
        None => None,
        Some(Value::String(s)) => {
            valid_status(s)?;
            Some(s.clone())
        }
        Some(_) => return Err(WireError::validation("status must be a string")),
    };
    let priority = match payload.get("priority") {
        None => None,
        Some(Value::String(s)) => {
            valid_priority(s)?;
            Some(s.clone())
        }
        Some(_) => return Err(WireError::validation("priority must be a string")),
    };
    let start_date = parse_dt(payload.get("start_date"), "start_date")?;
    let due_date = parse_dt(payload.get("due_date"), "due_date")?;
    let progress = payload.get("progress").and_then(Value::as_i64);
    if let Some(p) = progress {
        if !(0..=100).contains(&p) {
            return Err(WireError::validation("progress must be 0-100"));
        }
    }
    let parent_id: Option<Option<i64>> = match payload.get("parent_id") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(v) => match v.as_i64() {
            Some(i) => Some(Some(i)),
            None => {
                return Err(WireError::validation(
                    "parent_id must be an integer or null",
                ))
            }
        },
    };
    let linked_type: Option<Option<String>> = match payload.get("linked_entity_type") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => Some(Some(s.clone())),
        Some(_) => {
            return Err(WireError::validation(
                "linked_entity_type must be a string or null",
            ))
        }
    };
    let linked_id: Option<Option<i64>> = match payload.get("linked_entity_id") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(v) => match v.as_i64() {
            Some(i) => Some(Some(i)),
            None => {
                return Err(WireError::validation(
                    "linked_entity_id must be an integer or null",
                ))
            }
        },
    };
    // Desktop rule: linked_entity_type and linked_entity_id move together.
    // When either key is present the other must be too (null to clear) —
    // otherwise the pair can be left half-set (type with no id).
    if linked_type.is_some() != linked_id.is_some() {
        return Err(WireError::validation(
            "linked_entity_type and linked_entity_id must be set together",
        ));
    }

    let mut guard = store.conn();
    let base_updated_at: Option<String> = {
        let conn: &Connection = &guard;
        if get_task_row(conn, id, false)?.is_none() {
            return Err(WireError::not_found("Task not found"));
        }
        conn.query_row("SELECT updated_at FROM tasks WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .ok()
    };
    let tx = guard.transaction().map_err(WireError::from)?;
    {
        let conn: &Connection = &tx;
        if let Some(Some(p)) = parent_id {
            if get_task_row(conn, p, false)?.is_none() {
                return Err(WireError::not_found("Parent task not found"));
            }
            // Acyclic guard: a task cannot be reparented into its own
            // subtree.
            if in_subtree(conn, id, p)? {
                return Err(WireError::conflict(
                    "Cannot move a task under itself or its descendant",
                ));
            }
        }
        if let Some(t) = &title {
            conn.execute(
                "UPDATE tasks SET title = ?1 WHERE id = ?2",
                rusqlite::params![t, id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(n) = &notes {
            conn.execute(
                "UPDATE tasks SET notes = ?1 WHERE id = ?2",
                rusqlite::params![n, id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(s) = &status {
            conn.execute(
                "UPDATE tasks SET status = ?1 WHERE id = ?2",
                rusqlite::params![s, id],
            )
            .map_err(WireError::from)?;
            apply_status(conn, id, s)?;
        }
        if let Some(p) = &priority {
            conn.execute(
                "UPDATE tasks SET priority = ?1 WHERE id = ?2",
                rusqlite::params![p, id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(d) = &start_date {
            conn.execute(
                "UPDATE tasks SET start_date = ?1 WHERE id = ?2",
                rusqlite::params![d, id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(d) = &due_date {
            conn.execute(
                "UPDATE tasks SET due_date = ?1 WHERE id = ?2",
                rusqlite::params![d, id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(p) = progress {
            conn.execute(
                "UPDATE tasks SET progress = ?1 WHERE id = ?2",
                rusqlite::params![p, id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(p) = parent_id {
            // A moved task lands at the end of its new sibling group — the
            // fractional position is service-managed (desktop rule), so a
            // reparent can never silently keep a stale sibling position.
            let next: f64 = conn
                .query_row(
                    "SELECT COALESCE(MAX(position) + 1, 0.0) FROM tasks WHERE parent_id IS ?1",
                    rusqlite::params![p],
                    |r| r.get(0),
                )
                .unwrap_or(0.0);
            conn.execute(
                "UPDATE tasks SET parent_id = ?1, position = ?2 WHERE id = ?3",
                rusqlite::params![p, next, id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(t) = &linked_type {
            conn.execute(
                "UPDATE tasks SET linked_entity_type = ?1 WHERE id = ?2",
                rusqlite::params![t, id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(i) = linked_id {
            conn.execute(
                "UPDATE tasks SET linked_entity_id = ?1 WHERE id = ?2",
                rusqlite::params![i, id],
            )
            .map_err(WireError::from)?;
        }
        conn.execute(
            "UPDATE tasks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
            [id],
        )
        .map_err(WireError::from)?;
        // Sync outbox: per-group ops rebuilt from the post-write row
        // (uuid-FKs resolved), same as the entries contract.
        let touched_content = notes.is_some();
        let touched_meta = title.is_some()
            || status.is_some()
            || priority.is_some()
            || start_date.is_some()
            || due_date.is_some()
            || progress.is_some()
            || parent_id.is_some()
            || linked_type.is_some()
            || linked_id.is_some();
        if touched_content {
            enqueue_task_outbox(&tx, id, "update", "content", base_updated_at.as_deref())?;
        }
        if touched_meta {
            enqueue_task_outbox(&tx, id, "update", "meta", base_updated_at.as_deref())?;
        }
        tx.commit().map_err(WireError::from)?;
    }
    {
        let conn: &Connection = &guard;
        match get_task_row(conn, id, false)? {
            None => Err(WireError::internal("updated task not readable")),
            Some(t) => Ok(task_json(&t)),
        }
    }
}

pub fn delete(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let mut guard = store.conn();
    let bases: Vec<(i64, Option<String>)> = {
        let conn: &Connection = &guard;
        if get_task_row(conn, id, false)?.is_none() {
            return Err(WireError::not_found("Task not found"));
        }
        // Soft delete takes the WHOLE subtree; deleted_at on each row lets
        // restore skip branches that were separately deleted earlier.
        let ids = subtree_ids(conn, id)?;
        ids.iter()
            .map(|i| {
                conn.query_row("SELECT updated_at FROM tasks WHERE id = ?1", [i], |r| {
                    r.get(0)
                })
                .map(|ts| (*i, ts))
                .unwrap_or((*i, None))
            })
            .collect()
    };
    let tx = guard.transaction().map_err(WireError::from)?;
    let list = bases
        .iter()
        .map(|(i, _)| i.to_string())
        .collect::<Vec<_>>()
        .join(",");
    tx.execute(
        &format!(
            "UPDATE tasks SET is_deleted = 1, deleted_at = CURRENT_TIMESTAMP, \
             updated_at = CURRENT_TIMESTAMP WHERE id IN ({list})"
        ),
        [],
    )
    .map_err(WireError::from)?;
    // Sync outbox: every subtree row pushes its trash flag.
    for (row_id, base) in &bases {
        enqueue_task_outbox(&tx, *row_id, "update", "flags", base.as_deref())?;
    }
    tx.commit().map_err(WireError::from)?;
    Ok(Value::Null)
}

pub fn restore(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let mut guard = store.conn();
    let (ids, bases): (Vec<i64>, Vec<(i64, Option<String>)>) = {
        let conn: &Connection = &guard;
        if get_task_row(conn, id, true)?.is_none() {
            return Err(WireError::not_found("Task not found"));
        }
        // Desktop semantics: the requested task's whole subtree comes back
        // (delete removed the subtree, so restore is lossless for it), plus
        // the ancestor chain so the branch is reachable again — but never
        // sibling branches that were deleted separately.
        let mut ids: Vec<i64> = subtree_ids(conn, id)?;
        let mut cur = get_task_row(conn, id, true)?.map(|t| t.parent_id);
        while let Some(Some(p)) = cur {
            if !ids.contains(&p) {
                ids.push(p);
            }
            cur = get_task_row(conn, p, true)?.map(|t| t.parent_id);
        }
        let bases = ids
            .iter()
            .map(|i| {
                conn.query_row("SELECT updated_at FROM tasks WHERE id = ?1", [i], |r| {
                    r.get(0)
                })
                .map(|ts| (*i, ts))
                .unwrap_or((*i, None))
            })
            .collect();
        (ids, bases)
    };
    let tx = guard.transaction().map_err(WireError::from)?;
    let list = ids
        .iter()
        .map(|i| i.to_string())
        .collect::<Vec<_>>()
        .join(",");
    tx.execute(
        &format!(
            "UPDATE tasks SET is_deleted = 0, deleted_at = NULL, \
             updated_at = CURRENT_TIMESTAMP WHERE id IN ({list})"
        ),
        [],
    )
    .map_err(WireError::from)?;
    // Sync outbox: every restored row pushes its un-trash flag.
    for (row_id, base) in &bases {
        enqueue_task_outbox(&tx, *row_id, "update", "flags", base.as_deref())?;
    }
    tx.commit().map_err(WireError::from)?;
    {
        let conn: &Connection = &guard;
        match get_task_row(conn, id, false)? {
            None => Err(WireError::internal("restored task not readable")),
            Some(t) => Ok(task_json(&t)),
        }
    }
}

pub fn reorder(store: &Store, args: &Value) -> CmdResult {
    // router.ts sends { items: [...] } (tasksApi.reorderTasks body).
    let items: Vec<(i64, Option<i64>, f64)> = match args.get("items") {
        Some(Value::Array(a)) => {
            a.iter()
                .map(|v| {
                    let id = v
                        .get("id")
                        .and_then(Value::as_i64)
                        .ok_or_else(|| WireError::validation("items[].id must be an integer"))?;
                    let parent = match v.get("parent_id") {
                        None | Some(Value::Null) => None,
                        Some(p) => p.as_i64().map(Some).ok_or_else(|| {
                            WireError::validation("items[].parent_id must be an integer or null")
                        })?,
                    };
                    let position = v.get("position").and_then(Value::as_f64).ok_or_else(|| {
                        WireError::validation("items[].position must be a number")
                    })?;
                    if position < 0.0 {
                        return Err(WireError::validation("items[].position must be >= 0"));
                    }
                    Ok((id, parent, position))
                })
                .collect::<Result<_, _>>()?
        }
        _ => return Err(WireError::validation("items must be a non-empty list")),
    };
    if items.is_empty() {
        return Err(WireError::validation("items must be a non-empty list"));
    }

    let mut guard = store.conn();
    {
        let conn: &Connection = &guard;
        // All-or-nothing: validate every row and every parent before any
        // write, then apply the batch.
        for (id, parent, _pos) in &items {
            if get_task_row(conn, *id, false)?.is_none() {
                return Err(WireError::not_found(format!("Task {id} not found")));
            }
            if let Some(p) = parent {
                if get_task_row(conn, *p, false)?.is_none() {
                    return Err(WireError::not_found(format!("Parent task {p} not found")));
                }
            }
        }
        // Cycle-check the PROPOSED graph: stored parents overlaid with the
        // batch's own edges. Checking each edge against the stored tree
        // alone misses cycles formed inside the batch (A→B plus B→A).
        let mut parent_of: std::collections::HashMap<i64, Option<i64>> =
            std::collections::HashMap::new();
        {
            let mut stmt = conn
                .prepare("SELECT id, parent_id FROM tasks")
                .map_err(WireError::from)?;
            let rows: Vec<(i64, Option<i64>)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(WireError::from)?
                .filter_map(Result::ok)
                .collect();
            for (tid, pid) in rows {
                parent_of.insert(tid, pid);
            }
        }
        for (id, parent, _) in &items {
            parent_of.insert(*id, *parent);
        }
        for start in parent_of.keys().copied().collect::<Vec<_>>() {
            let mut seen = std::collections::HashSet::new();
            let mut cur = Some(start);
            while let Some(c) = cur {
                if !seen.insert(c) {
                    return Err(WireError::conflict(
                        "reorder would create a cycle (task under its own descendant)",
                    ));
                }
                cur = parent_of.get(&c).copied().flatten();
            }
        }
        {
            let tx = guard.transaction().map_err(WireError::from)?;
            for (id, parent, pos) in &items {
                let base: Option<String> = tx
                    .query_row("SELECT updated_at FROM tasks WHERE id = ?1", [id], |r| {
                        r.get(0)
                    })
                    .ok();
                tx.execute(
                    "UPDATE tasks SET parent_id = ?1, position = ?2, \
                     updated_at = CURRENT_TIMESTAMP WHERE id = ?3",
                    rusqlite::params![parent, pos, id],
                )
                .map_err(WireError::from)?;
                // Sync outbox: a drag-drop is a meta-group change (parent +
                // position travel as parent_uuid/position).
                enqueue_task_outbox(&tx, *id, "update", "meta", base.as_deref())?;
            }
            tx.commit().map_err(WireError::from)?;
        }
    }
    Ok(json!({ "reordered": items.len() }))
}

// ── Sync outbox (Phase F: tasks push with uuid-encoded FK identity) ───────
//
// The desktop's tasks field groups: content (notes), meta (title/status/
// priority/dates/progress/parent_uuid/position/linked pair), flags (trash).
// FK identity crosses the wire as UUIDs (protocol §2 — integer ids never
// are identity); the desktop resolves parent_uuid and the polymorphic
// linked_entity_uuid to its own ids on apply.

fn enqueue_task_outbox(
    conn: &Connection,
    id: i64,
    op: &str,
    field_group: &str,
    base_updated_at: Option<&str>,
) -> Result<(), WireError> {
    let data: Value = conn
        .query_row(
            "SELECT title, notes, status, priority, start_date, due_date, progress, \
             parent_id, position, linked_entity_type, linked_entity_id, is_deleted, deleted_at, \
             (SELECT uuid FROM tasks p WHERE p.id = tasks.parent_id), \
             (SELECT uuid FROM entries e WHERE e.id = linked_entity_id AND \
               linked_entity_type = 'entry'), \
             (SELECT uuid FROM notes n WHERE n.id = linked_entity_id AND \
               linked_entity_type = 'note') \
             FROM tasks WHERE id = ?1",
            [id],
            |r| {
                let parent_uuid: Option<String> = r.get(13)?;
                let linked_entry_uuid: Option<String> = r.get(14)?;
                let linked_note_uuid: Option<String> = r.get(15)?;
                let linked_uuid = linked_entry_uuid.or(linked_note_uuid);
                let linked_type: Option<String> = r.get(9)?;
                Ok(if op == "create" {
                    json!({
                        "title": r.get::<_, String>(0)?,
                        "notes": r.get::<_, Option<String>>(1)?,
                        "status": r.get::<_, String>(2)?,
                        "priority": r.get::<_, String>(3)?,
                        "start_date": r.get::<_, Option<String>>(4)?,
                        "due_date": r.get::<_, Option<String>>(5)?,
                        "progress": r.get::<_, Option<i64>>(6)?,
                        "parent_uuid": parent_uuid,
                        "position": r.get::<_, f64>(8)?,
                        "linked_entity_type": linked_type,
                        "linked_entity_uuid": linked_uuid,
                        "is_deleted": r.get::<_, i64>(11)? != 0,
                    })
                } else if field_group == "content" {
                    json!({ "notes": r.get::<_, Option<String>>(1)? })
                } else if field_group == "meta" {
                    json!({
                        "title": r.get::<_, String>(0)?,
                        "status": r.get::<_, String>(2)?,
                        "priority": r.get::<_, String>(3)?,
                        "start_date": r.get::<_, Option<String>>(4)?,
                        "due_date": r.get::<_, Option<String>>(5)?,
                        "progress": r.get::<_, Option<i64>>(6)?,
                        "parent_uuid": parent_uuid,
                        "position": r.get::<_, f64>(8)?,
                        "linked_entity_type": linked_type,
                        "linked_entity_uuid": linked_uuid,
                    })
                } else {
                    json!({
                        "is_deleted": r.get::<_, i64>(11)? != 0,
                        "deleted_at": r.get::<_, Option<String>>(12)?,
                    })
                })
            },
        )
        .map_err(WireError::from)?;
    crate::sync::push::enqueue_outbox(conn, "tasks", id, op, field_group, base_updated_at, &data)
}
