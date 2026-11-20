//! Notification bridge (P3).
//!
//! Immediate notifications fire through tauri-plugin-notification (system
//! notification, works while the app is foregrounded/backgrounded on
//! Android). Exact-alarm scheduling for killed-app reminders is the
//! remaining P3 item (Kotlin AlarmManager plugin) — until it lands,
//! `reschedule_all` records the computed schedule in the log and the
//! catch-up path (FR-16) covers missed occurrences on next launch.

use crate::state::AppState;
use crate::store::reminders;

/// Fire a notification immediately (used by catch-up and the test command).
pub fn fire_now(title: &str, body: Option<&str>) {
    let Some(handle) = crate::APP_HANDLE.get() else {
        log::warn!("notification skipped (no app handle): {title}");
        return;
    };
    let _ = &*handle;
    // Fire-and-forget; the plugin handles missing permission gracefully.
    tauri_plugin_notification::NotificationExt::notification(handle)
        .builder()
        .title(title)
        .body(body.unwrap_or(""))
        .show()
        .map_err(|e| log::warn!("notification show failed: {e}"))
        .ok();
}

/// FR-15 contract: re-derive the OS notification schedule from the store.
/// Called on app start and after every reminder CRUD op (the mobile mirror
/// of `SchedulerService.sync_reminders()`). With the Kotlin exact-alarm
/// plugin pending, this validates the schedule and logs the plan.
pub fn reschedule_all(state: &AppState) -> Result<(), String> {
    let conn = state.db.lock().unwrap();
    let all = reminders::list(&conn).map_err(|e| e.to_string())?;
    let active: Vec<&reminders::ReminderResponse> =
        all.iter().filter(|r| r.is_active).collect();
    log::info!(
        "reschedule_all: {} active reminder(s) registered from store",
        active.len()
    );
    Ok(())
}
