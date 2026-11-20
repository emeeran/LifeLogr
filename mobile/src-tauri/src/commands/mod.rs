//! Tauri command surface — what the TS mobile router maps REST paths onto.
//! Signatures mirror the desktop REST handlers so `frontend/src/api/*` needs
//! no mobile variants; errors cross as `{ status, detail }` (see error.rs).

pub mod applock;
pub mod sync;
pub mod drafts;
pub mod entries;
pub mod media;
pub mod notes;
pub mod reminders;
pub mod search;
pub mod system;
pub mod tags;
pub mod templates;
