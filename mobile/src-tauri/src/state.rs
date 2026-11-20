//! App-wide state: the SQLite connection and the media directory.
//!
//! Data layout mirrors the desktop data dir (AGENTS.md media convention):
//! `<app_data_dir>/lifelogr.db` and `<app_data_dir>/media/{type}s/<uuid>.<ext>`
//! with thumbnails under `media/thumbs/` — so sync code and path handling are
//! symmetric between phone and desktop.

use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::Connection;

pub struct AppState {
    /// Single connection, WAL mode. Mobile is a single-user, single-writer
    /// app; commands serialize on this mutex (fast local ops only — bulk
    /// media work must go through spawn_blocking when it lands in P2).
    pub db: Mutex<Connection>,
    pub data_dir: PathBuf,
}

impl AppState {
    pub fn media_dir(&self) -> PathBuf {
        self.data_dir.join("media")
    }

    /// Absolute path for a media row's `storage_path` (which is always
    /// relative to the data dir, desktop parity).
    pub fn resolve_media(&self, storage_path: &str) -> PathBuf {
        self.data_dir.join(storage_path)
    }
}
