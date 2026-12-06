//! The canonical mobile schema, single-sourced from the repo.
//!
//! `docs/schema/mobile-store.sql` is the contract the plan pins (§3): this
//! crate `include_str!`s it verbatim so the Rust store and the doc can never
//! drift — editing the doc changes the store. The CI schema-drift check
//! (plan §8) compares the same file against the desktop ORM models.

/// The full DDL: idempotent (`IF NOT EXISTS` throughout), applies with
/// `execute_batch`. Includes the FTS5 shadow tables + trigger contract and
/// the sync bookkeeping tables (outbox, tombstones, merge markers).
pub const SCHEMA_SQL: &str = include_str!("../../../../docs/schema/mobile-store.sql");

/// Bump when the schema changes; `store::migrate` walks 0..=CURRENT.
/// v1 = the Phase B base schema as committed with the plan.
/// v2 = Phase E: the `media_files` transfer bookkeeping table.
/// v3 = H5: the FTS decrypt triggers drop their delete-by-rowid (the
/// encrypt trigger already removed the row; deleting a missing row is the
/// SQLITE_CORRUPT case this build's SQLite rejects).
/// v4 = H5 round 2: the encrypt triggers use the FTS 'delete' command with
/// OLD values (delete-by-rowid on the just-changed row is the same
/// SQLITE_CORRUPT case).
/// v5 = Calendar events + Tasks removed: their sync bookkeeping rows
/// (outbox/merge markers/tombstones/cursors) are cleared.
pub const SCHEMA_VERSION: i64 = 5;
