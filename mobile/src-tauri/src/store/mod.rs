//! On-device SQLite store. Canonical DDL: `docs/schema/mobile-store.sql`.

pub mod drafts;
pub mod entries;
pub mod fts;
pub mod media;
pub mod notes;
pub mod outbox;
pub mod reminders;
pub mod search;
pub mod schema;
pub mod tags;
pub mod templates;
pub mod types;
