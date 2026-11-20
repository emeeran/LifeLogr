//! Reminder commands — `/reminders` surface + the FR-15 re-registration
//! contract and FR-16 catch-up. Notifications themselves fire through the
//! P3 alarm bridge (see notifications.rs); every CRUD op here calls
//! `notifications::reschedule_all` so the OS schedule always mirrors the
//! store — the same contract as `SchedulerService.sync_reminders()`.

use serde_json::Value;
use tauri::State;

use crate::error::CommandError;
use crate::state::AppState;
use crate::store::reminders as store;
use crate::store::types::now_ts;

fn reschedule(state: &AppState) {
    if let Err(e) = crate::notifications::reschedule_all(state) {
        log::warn!("reminder reschedule failed: {e}");
    }
}

/// Startup catch-up, callable from setup (no State wrapper).
pub fn run_startup_catchup(state: &AppState) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    let to = now_ts();
    let from = (chrono::Utc::now() - chrono::Duration::days(3))
        .format("%Y-%m-%d %H:%M:%S")
        .to_string();
    for r in store::due_between(&conn, &from, &to)? {
        log::info!("catch-up: firing missed reminder {} ({})", r.id, r.title);
        store::mark_fired(&conn, r.id, &to)?;
        crate::notifications::fire_now(&r.title, r.message.as_deref());
    }
    Ok(())
}

#[tauri::command]
pub fn reminders_list(state: State<AppState>) -> Result<Vec<store::ReminderResponse>, CommandError> {
    let conn = state.db.lock().unwrap();
    store::list(&conn)
}

#[tauri::command]
pub fn reminders_create(
    state: State<AppState>,
    payload: Value,
) -> Result<store::ReminderResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    let created = store::create(
        &conn,
        payload
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("Reminder")
            .to_string(),
        payload.get("message").and_then(|v| v.as_str()).map(String::from),
        payload
            .get("reminder_time")
            .and_then(|v| v.as_str())
            .unwrap_or("09:00")
            .to_string(),
        payload
            .get("days_of_week")
            .and_then(|v| v.as_str())
            .unwrap_or("1,2,3,4,5")
            .to_string(),
    )?;
    reschedule(&state);
    Ok(created)
}

#[tauri::command]
pub fn reminders_update(
    state: State<AppState>,
    id: i64,
    payload: Value,
) -> Result<store::ReminderResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    let updated = store::update(&conn, id, &payload)?;
    reschedule(&state);
    Ok(updated)
}

#[tauri::command]
pub fn reminders_delete(state: State<AppState>, id: i64) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    store::delete(&conn, id)?;
    reschedule(&state);
    Ok(())
}

/// Catch-up (FR-16): fire notifications for occurrences missed while the app
/// was dead, mark them fired (through the outbox so it syncs), then
/// re-register the schedule. Runs at app start.
#[tauri::command]
pub fn reminders_catchup(state: State<AppState>) -> Result<Vec<store::ReminderResponse>, CommandError> {
    run_startup_catchup(&state)?;
    reschedule(&state);
    store::list(&state.db.lock().unwrap())
}

#[tauri::command]
pub fn reminders_test(state: State<AppState>, id: i64) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    let r = store::get_row(&conn, id)?;
    crate::notifications::fire_now(&r.title, r.message.as_deref());
    Ok(())
}
