//! LifeLogr mobile — Tauri v2 Android shell around the shared Vue SPA with an
//! on-device SQLite store (PRD Option D). The webview makes no outbound
//! network calls; sync runs in Rust (P4).

mod commands;
mod error;
mod media;
mod notifications;
mod state;
mod sync;
mod store;

use state::AppState;
use tauri::Manager;

/// Global app handle so notifications can fire from store-level code paths.
pub static APP_HANDLE: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .register_uri_scheme_protocol("media", |ctx, request| {
            media::protocol::handle(ctx.app_handle(), request)
        })
        .setup(|app| {
            let handle = app.handle().clone();
            APP_HANDLE.set(handle.clone()).ok();

            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(data_dir.join("media").join("thumbs"))?;
            let db = store::schema::open(&data_dir.join("lifelogr.db"))
                .map_err(|e| std::io::Error::other(format!("store open failed: {e}")))?;
            let state = AppState {
                db: std::sync::Mutex::new(db),
                data_dir,
            };
            // FR-15/FR-16: catch up on reminders missed while dead (fires
            // notifications + marks fired through the outbox), then
            // re-register the schedule from the store — the mobile mirror of
            // SchedulerService.sync_reminders().
            if let Err(e) = crate::commands::reminders::run_startup_catchup(&state) {
                log::warn!("startup reminder catch-up failed: {e}");
            }
            if let Err(e) = notifications::reschedule_all(&state) {
                log::warn!("startup reminder reschedule failed: {e}");
            }
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // app lock
            commands::applock::applock_is_set,
            commands::applock::applock_set,
            commands::applock::applock_verify,
            commands::applock::applock_clear,
            // entries
            commands::entries::entries_list,
            commands::entries::entries_get,
            commands::entries::entries_create,
            commands::entries::entries_update,
            commands::entries::entries_delete,
            commands::entries::entries_restore,
            commands::entries::entries_purge,
            commands::entries::entries_trash,
            commands::entries::entries_trash_empty,
            commands::entries::entries_merge,
            commands::entries::entries_search,
            commands::entries::entries_calendar,
            commands::entries::entries_on_this_day,
            commands::entries::entries_stats,
            // tags
            commands::tags::tags_list,
            commands::tags::tags_create,
            commands::tags::tags_update,
            commands::tags::tags_delete,
            // templates
            commands::templates::templates_list,
            commands::templates::templates_create,
            // notes
            commands::notes::notes_list,
            commands::notes::notes_get,
            commands::notes::notes_create,
            commands::notes::notes_update,
            commands::notes::notes_delete,
            commands::notes::notes_restore,
            commands::notes::notes_set_pinned,
            commands::notes::notes_folders_list,
            commands::notes::notes_folders_create,
            commands::notes::notes_folders_update,
            commands::notes::notes_folders_delete,
            commands::notes::notes_pages_create,
            commands::notes::notes_pages_update,
            commands::notes::notes_pages_delete,
            // drafts
            commands::drafts::drafts_get,
            commands::drafts::drafts_save,
            commands::drafts::drafts_clear,
            // reminders
            commands::reminders::reminders_list,
            commands::reminders::reminders_create,
            commands::reminders::reminders_update,
            commands::reminders::reminders_delete,
            commands::reminders::reminders_catchup,
            commands::reminders::reminders_test,
            // system
            commands::system::app_version,
            commands::system::system_integrity,
            // search
            commands::search::search_all,
            // sync
            commands::sync::sync_status,
            commands::sync::sync_pair,
            commands::sync::sync_run_now,
            commands::sync::sync_unpair,
            // media + recordings
            commands::media::media_upload,
            commands::media::media_get,
            commands::media::media_list_by_entry,
            commands::media::media_list_all,
            commands::media::media_delete,
            commands::media::notes_media_upload,
            commands::media::notes_media_list,
            commands::media::recordings_upload,
            commands::media::recordings_list_by_entry,
            commands::media::recordings_delete,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
