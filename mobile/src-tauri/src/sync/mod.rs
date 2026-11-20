//! Mobile sync engine (P4) — speaks docs/plans/sync-protocol.md against the
//! desktop's `/api/v1/sync/*` LAN listener.
//!
//! Flow: pair (code → P) → session open (HKDF key) → bootstrap (first sync)
//! → changes pull (cursor per entity) → outbox push → media pull (thumbs
//! first per PRD FR-20; full blobs on first open). All session bodies are
//! enveloped (AES-256-GCM, AAD = device:counter, monotonic counter).

pub mod codec;
pub mod engine;
