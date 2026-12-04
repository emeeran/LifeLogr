//! System commands — the integrity report the SPA's health surfaces read.
//!
//! Mirrors the desktop's `GET /api/v1/system/integrity` envelope
//! (`{ran_at, checks, summary}`) with the three checks a phone can actually
//! run: a SQLite quick_check, foreign-key consistency, and the FTS index's
//! presence (the pull applies rows through triggers, so a missing index
//! would silently break search — surface it loudly instead).

use serde_json::{json, Value};

use crate::error::{CmdResult, WireError};
use crate::Store;

struct Check {
    id: &'static str,
    label: &'static str,
    status: &'static str,
    detail: String,
}

fn check_json(c: &Check) -> Value {
    json!({
        "id": c.id,
        "status": c.status,
        "label": c.label,
        "detail": c.detail,
        "hint": Value::Null,
    })
}

pub fn integrity(store: &Store) -> CmdResult {
    store.with(|conn| {
        let quick = conn
            .query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))
            .unwrap_or_else(|e| format!("quick_check failed: {e}"));
        let quick_check = if quick == "ok" {
            Check { id: "db", label: "Database", status: "ok", detail: quick }
        } else {
            Check { id: "db", label: "Database", status: "error", detail: quick }
        };

        // PRAGMA foreign_key_check returns one row per violation across
        // EVERY table (not just the three we happen to know about).
        let mut fk_stmt = conn
            .prepare("PRAGMA foreign_key_check")
            .map_err(WireError::from)?;
        let fk_violations: i64 = fk_stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map(|rows| rows.filter_map(Result::ok).count() as i64)
            .map_err(WireError::from)?;
        let fk_check = if fk_violations == 0 {
            Check {
                id: "fk",
                label: "Referential integrity",
                status: "ok",
                detail: "no violations".into(),
            }
        } else {
            Check {
                id: "fk",
                label: "Referential integrity",
                status: "error",
                detail: format!("{fk_violations} foreign key violation(s)"),
            }
        };

        let fts_present: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='entries_fts')",
                [],
                |r| r.get(0),
            )
            .unwrap_or(false);
        let fts_check = if fts_present {
            Check { id: "fts", label: "Search index", status: "ok", detail: "entries_fts installed".into() }
        } else {
            Check { id: "fts", label: "Search index", status: "error", detail: "entries_fts missing — search falls back to LIKE".into() }
        };

        let checks = [quick_check, fk_check, fts_check];
        let ok = checks.iter().filter(|c| c.status == "ok").count() as i64;
        let error = checks.iter().filter(|c| c.status == "error").count() as i64;
        Ok(json!({
            "ran_at": Value::Null, // the SPA renders the cached report's time; the phone always runs live
            "checks": checks.iter().map(check_json).collect::<Vec<_>>(),
            "summary": { "ok": ok, "warn": 0, "error": error },
        }))
    })
}
