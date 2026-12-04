//! The command surface: the single dispatch entry the Tauri shell wraps.
//!
//! Command names, argument names and response JSON mirror
//! `frontend/src/api/mobile/router.ts` (the route table IS the contract) and
//! the desktop's FastAPI response shapes. `mobile/route-manifest.json` pins
//! the set; `tests/contract.rs` fails CI if the manifest and this module
//! drift apart. Args arrive exactly as Tauri delivers them: one JSON object
//! whose keys are the invoke argument names (e.g. `{"payload": {...}}`).

pub mod drafts;
pub mod entries;
pub mod events;
pub mod notes;
pub mod search;
pub mod system;
pub mod tags;
pub mod tasks;

use serde_json::Value;

use crate::error::{CmdResult, WireError};
use crate::Store;

/// Every command the core implements. Kept in route-manifest order and
/// asserted against the manifest by the contract test.
pub const COMMANDS: &[&str] = &[
    "entries_list",
    "entries_get",
    "entries_create",
    "entries_update",
    "entries_delete",
    "entries_restore",
    "entries_purge",
    "entries_trash",
    "entries_trash_empty",
    "events_list",
    "events_get",
    "events_create",
    "events_update",
    "events_delete",
    "events_restore",
    "events_trash",
    "entries_merge",
    "entries_search",
    "entries_calendar",
    "entries_on_this_day",
    "entries_stats",
    "drafts_get",
    "drafts_save",
    "tags_list",
    "tags_create",
    "tags_update",
    "tags_delete",
    "templates_list",
    "templates_create",
    "notes_list",
    "notes_search",
    "notes_get",
    "notes_create",
    "notes_update",
    "notes_delete",
    "notes_restore",
    "notes_set_pinned",
    "notes_folders_list",
    "notes_folders_create",
    "notes_folders_update",
    "notes_folders_delete",
    "notes_pages_create",
    "notes_pages_update",
    "notes_pages_delete",
    "tasks_list",
    "tasks_get",
    "tasks_create",
    "tasks_update",
    "tasks_delete",
    "tasks_restore",
    "tasks_reorder",
    "search_all",
    "system_integrity",
];

/// Dispatch a command by name. The shell's typed wrappers build the same
/// argument objects the tests build, so there is exactly one code path.
pub fn dispatch(store: &Store, command: &str, args: &Value) -> CmdResult {
    match command {
        "entries_list" => entries::list(store, args),
        "entries_get" => entries::get(store, args),
        "entries_create" => entries::create(store, args),
        "entries_update" => entries::update(store, args),
        "entries_delete" => entries::delete(store, args),
        "entries_restore" => entries::restore(store, args),
        "entries_purge" => entries::purge(store, args),
        "entries_trash" => entries::trash(store, args),
        "entries_trash_empty" => entries::trash_empty(store),
        "events_list" => events::list(store, args),
        "events_get" => events::get(store, args),
        "events_create" => events::create(store, args),
        "events_update" => events::update(store, args),
        "events_delete" => events::delete(store, args),
        "events_restore" => events::restore(store, args),
        "events_trash" => events::trash(store, args),
        "entries_merge" => entries::merge(store, args),
        "entries_search" => entries::search(store, args),
        "entries_calendar" => entries::calendar(store, args),
        "entries_on_this_day" => entries::on_this_day(store),
        "entries_stats" => entries::stats(store, args),
        "drafts_get" => drafts::get(store),
        "drafts_save" => drafts::save(store, args),
        "tags_list" => tags::list(store),
        "tags_create" => tags::create(store, args),
        "tags_update" => tags::update(store, args),
        "tags_delete" => tags::delete(store, args),
        "templates_list" => tags::templates_list(store),
        "templates_create" => tags::templates_create(store, args),
        "notes_list" => notes::list(store, args),
        "notes_search" => notes::search(store, args),
        "notes_get" => notes::get(store, args),
        "notes_create" => notes::create(store, args),
        "notes_update" => notes::update(store, args),
        "notes_delete" => notes::delete(store, args),
        "notes_restore" => notes::restore(store, args),
        "notes_set_pinned" => notes::set_pinned(store, args),
        "notes_folders_list" => notes::folders_list(store),
        "notes_folders_create" => notes::folders_create(store, args),
        "notes_folders_update" => notes::folders_update(store, args),
        "notes_folders_delete" => notes::folders_delete(store, args),
        "notes_pages_create" => notes::pages_create(store, args),
        "notes_pages_update" => notes::pages_update(store, args),
        "notes_pages_delete" => notes::pages_delete(store, args),
        "tasks_list" => tasks::list(store, args),
        "tasks_get" => tasks::get(store, args),
        "tasks_create" => tasks::create(store, args),
        "tasks_update" => tasks::update(store, args),
        "tasks_delete" => tasks::delete(store, args),
        "tasks_restore" => tasks::restore(store, args),
        "tasks_reorder" => tasks::reorder(store, args),
        "search_all" => search::search_all(store, args),
        "system_integrity" => system::integrity(store),
        other => Err(WireError::not_found(format!("unknown command: {other}"))),
    }
}

// ── Argument helpers (invoke args are always a JSON object) ────────────────

pub(crate) fn arg_i64(args: &Value, key: &str) -> Result<i64, WireError> {
    args.get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| WireError::validation(format!("missing or non-integer argument: {key}")))
}

pub(crate) fn arg_opt_i64(args: &Value, key: &str) -> Result<Option<i64>, WireError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_i64()
            .map(Some)
            .ok_or_else(|| WireError::validation(format!("non-integer argument: {key}"))),
    }
}

pub(crate) fn arg_str(args: &Value, key: &str) -> Result<String, WireError> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| WireError::validation(format!("missing or non-string argument: {key}")))
}

/// The `payload` object of POST/PATCH commands (router.ts wraps the body).
pub(crate) fn arg_payload(args: &Value) -> Result<&Value, WireError> {
    args.get("payload")
        .ok_or_else(|| WireError::validation("missing argument: payload"))
}
