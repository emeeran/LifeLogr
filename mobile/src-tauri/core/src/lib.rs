//! LifeSuvadi mobile core — the phone's on-device store and command surface.
//!
//! This crate is deliberately Tauri-independent: it owns the SQLite store
//! (schema + migrations from `docs/schema/mobile-store.sql`, the single
//! source of truth), the entry/drafts/system commands whose JSON shapes
//! mirror the desktop FastAPI responses, and the wire-error contract the
//! SPA's `api/mobile/errors.ts` maps onto `ApiError`. The Tauri shell
//! (`mobile/src-tauri`) is a thin typed wrapper over [`commands::dispatch`],
//! so everything here is testable on the host with `cargo test` — the
//! Phase B spike's whole point (docs/plans/2026-12-04-android-plan.md §5).

pub mod commands;
pub mod error;
pub mod schema;
pub mod store;
pub mod sync;
pub mod util;

pub use error::{CmdResult, WireError};
pub use store::Store;
