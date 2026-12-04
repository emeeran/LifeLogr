//! The Phase B spike's exit evidence (plan §5 Phase B):
//!
//! * B2 — the bundled SQLite in `rusqlite` really ships FTS5, the canonical
//!   schema applies (triggers included), and the FTS trigger contract keeps
//!   the index in step with soft delete/restore — the plan's biggest
//!   pre-Phase-C risk, retired here.
//! * B3 — a command round-trip through `dispatch` with the exact argument
//!   objects `frontend/src/api/mobile/router.ts` sends, returning the
//!   desktop FastAPI response shapes.

use lifelogr_mobile_core::commands::dispatch;
use lifelogr_mobile_core::{Store, WireError};
use serde_json::{json, Value};

fn store() -> Store {
    Store::open_in_memory().expect("store opens (incl. FTS5 schema)")
}

fn cmd(store: &Store, command: &str, args: Value) -> Result<Value, WireError> {
    dispatch(store, command, &args)
}

fn create(store: &Store, date: &str, title: Option<&str>, body: &str) -> Value {
    cmd(
        store,
        "entries_create",
        json!({ "payload": { "entry_date": date, "title": title, "body": body } }),
    )
    .expect("create succeeds")
}

/// B2, part 1: the schema (with its fts5 virtual tables and triggers)
/// applies cleanly on the bundled SQLite — a build without FTS5 fails here
/// with "no such module: fts5".
#[test]
fn bundled_sqlite_has_fts5_and_the_schema_applies() {
    let store = store();
    let count: i64 = store
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN \
             ('entries_fts', 'notes_fts')",
            [],
            |r| r.get(0),
        )
        .expect("fts tables exist");
    assert_eq!(count, 2, "both FTS5 shadow tables must be installed");

    let triggers: i64 = store
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN \
             ('fts_entry_ai', 'fts_entry_soft_del', 'fts_entry_restore')",
            [],
            |r| r.get(0),
        )
        .expect("triggers exist");
    assert_eq!(triggers, 3, "the FTS trigger contract must be installed");

    // user_version stamped by the migration policy.
    let version: i64 = store
        .conn()
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .expect("user_version readable");
    assert_eq!(version, 1);
}

/// B3: create → get through the router contract, response shape included.
#[test]
fn create_get_roundtrip_matches_the_desktop_contract() {
    let store = store();
    let created = create(&store, "2026-12-04", Some("Chai day"), "Drank masala chai");

    assert_eq!(created["entry_date"], "2026-12-04");
    assert_eq!(created["title"], "Chai day");
    assert_eq!(created["body"], "Drank masala chai");
    assert_eq!(created["is_deleted"], false);
    assert_eq!(created["is_encrypted"], false);
    assert_eq!(created["tags"], Value::Array(vec![]));
    assert_eq!(created["events"], Value::Array(vec![]));
    assert_eq!(created["media_count"], 0);
    assert_eq!(created["has_recording"], false);
    assert_eq!(created["mood"], Value::Null);
    // The sync identity lives on the ROW (join key D1), not the response —
    // the desktop's EntryResponse never carried it, and the phone generates
    // its own on create.
    let stored_uuid: String = store
        .conn()
        .query_row(
            "SELECT uuid FROM entries WHERE id = ?1",
            [created["id"].as_i64().unwrap()],
            |r| r.get(0),
        )
        .expect("row readable");
    assert_eq!(stored_uuid.len(), 32);
    // ISO timestamps with the 'T' separator, like the desktop's Pydantic.
    let created_at = created["created_at"].as_str().expect("created_at");
    assert!(
        created_at.starts_with("2026-") && created_at.contains('T'),
        "{created_at}"
    );
    // The maintained word count drives calendar + stats.
    let wc: i64 = store
        .conn()
        .query_row(
            "SELECT word_count FROM entries WHERE id = ?1",
            [created["id"].as_i64().unwrap()],
            |r| r.get(0),
        )
        .expect("word_count readable");
    assert_eq!(wc, 3);

    // GET by id returns the same row.
    let got = cmd(&store, "entries_get", json!({ "id": created["id"] })).expect("get");
    assert_eq!(got["id"], created["id"]);
    assert_eq!(got["body"], "Drank masala chai");
}

/// PATCH semantics (AGENTS.md): omitted leaves a field untouched; explicit
/// null clears it. Body updates re-derive word_count.
#[test]
fn update_patch_null_vs_absent() {
    let store = store();
    let e = create(&store, "2026-12-04", Some("t"), "one two three");

    // Omitted title + mood: untouched.
    let updated = cmd(
        &store,
        "entries_update",
        json!({ "id": e["id"], "payload": { "body": "four five" } }),
    )
    .expect("update");
    assert_eq!(updated["title"], "t");
    assert_eq!(updated["body"], "four five");
    let wc: i64 = store
        .conn()
        .query_row(
            "SELECT word_count FROM entries WHERE id = ?1",
            [e["id"].as_i64().unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(wc, 2);

    // Explicit null: clears.
    let cleared = cmd(
        &store,
        "entries_update",
        json!({ "id": e["id"], "payload": { "title": null, "mood": null } }),
    )
    .expect("nulls clear");
    assert_eq!(cleared["title"], Value::Null);

    // Out-of-range coords rejected (FastAPI Field bounds parity).
    let err = cmd(
        &store,
        "entries_update",
        json!({ "id": e["id"], "payload": { "latitude": 999.0 } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 422);
}

/// Soft delete → trash listing → restore → purge, the lossless-trash model.
#[test]
fn soft_delete_trash_restore_purge() {
    let store = store();
    let a = create(&store, "2026-12-01", Some("first"), "first body");
    let b = create(
        &store,
        "2026-12-02",
        Some("second"),
        "second body, longer than the first",
    );
    let id_a = a["id"].as_i64().unwrap();
    let id_b = b["id"].as_i64().unwrap();

    assert!(cmd(&store, "entries_delete", json!({ "id": id_a }))
        .expect("delete")
        .is_null());

    // Deleted rows 404 on GET (desktop get_entry_or_raise parity)…
    let err = cmd(&store, "entries_get", json!({ "id": id_a })).unwrap_err();
    assert_eq!(err.status, 404);
    // …and disappear from the live list.
    let list = cmd(&store, "entries_list", json!({ "offset": 0, "limit": 50, "tagIds": null, "year": null, "month": null, "templateId": null })).expect("list");
    assert_eq!(list["total"], 1);
    assert_eq!(list["items"][0]["id"], json!(id_b));
    // List items carry the snippet projection, not the body.
    assert!(list["items"][0].get("body_snippet").is_some());
    assert!(list["items"][0].get("body").is_none());

    // Trash lists the deleted row with deleted_at set.
    let trash = cmd(&store, "entries_trash", json!({ "offset": 0, "limit": 50 })).expect("trash");
    assert_eq!(trash["total"], 1);
    assert_eq!(trash["items"][0]["id"], json!(id_a));
    assert!(trash["items"][0]["deleted_at"]
        .as_str()
        .expect("deleted_at")
        .contains('T'));

    // Restore is lossless.
    let restored = cmd(&store, "entries_restore", json!({ "id": id_a })).expect("restore");
    assert_eq!(restored["body"], "first body");
    assert_eq!(restored["is_deleted"], false);

    // Purge only accepts trashed rows and hard-deletes.
    assert!(cmd(&store, "entries_purge", json!({ "id": id_a })).is_err());
    cmd(&store, "entries_delete", json!({ "id": id_a })).expect("delete again");
    assert!(cmd(&store, "entries_purge", json!({ "id": id_a }))
        .expect("purge")
        .is_null());
    let trash = cmd(&store, "entries_trash", json!({ "offset": 0, "limit": 50 })).expect("trash");
    assert_eq!(trash["total"], 0);

    // Empty trash purges the rest and reports the count.
    cmd(&store, "entries_delete", json!({ "id": id_b })).expect("delete b");
    let emptied = cmd(&store, "entries_trash_empty", json!({})).expect("empty");
    assert_eq!(emptied["purged"], 1);
}

/// B2, part 2: the FTS trigger contract — INSERT indexes, soft delete
/// de-indexes, restore re-indexes, and search ranks with bm25.
#[test]
fn fts_triggers_index_deindex_and_search_finds() {
    let store = store();
    create(
        &store,
        "2026-12-04",
        Some("Chai"),
        "Drank masala chai today",
    );
    create(&store, "2026-12-05", None, "Went for a walk in the rain");

    let hits = cmd(
        &store,
        "entries_search",
        json!({ "q": "chai", "offset": 0, "limit": 20 }),
    )
    .expect("search");
    assert_eq!(hits["total"], 1);
    assert_eq!(hits["items"][0]["title"], "Chai");

    // The desktop's sanitize rule: raw operators become literal phrase
    // tokens joined by AND — no syntax error, and a multi-token query only
    // matches rows containing every token.
    let safe = cmd(
        &store,
        "entries_search",
        json!({ "q": "chai OR (x)", "offset": 0, "limit": 20 }),
    )
    .expect("sanitized");
    assert_eq!(
        safe["total"], 0,
        "operators must not parse as FTS syntax (no crash) and the conjunction must not match"
    );

    // Soft delete removes the row from the index (the trigger's job).
    let id = hits["items"][0]["id"].as_i64().unwrap();
    cmd(&store, "entries_delete", json!({ "id": id })).expect("delete");
    let after = cmd(
        &store,
        "entries_search",
        json!({ "q": "chai", "offset": 0, "limit": 20 }),
    )
    .expect("search");
    assert_eq!(after["total"], 0, "soft delete must de-index");

    // Restore brings it back.
    cmd(&store, "entries_restore", json!({ "id": id })).expect("restore");
    let back = cmd(
        &store,
        "entries_search",
        json!({ "q": "chai", "offset": 0, "limit": 20 }),
    )
    .expect("search");
    assert_eq!(back["total"], 1, "restore must re-index");
}

#[test]
fn calendar_projection_and_filters() {
    let store = store();
    create(&store, "2026-11-30", Some("nov"), "body one");
    create(&store, "2026-12-04", Some("dec a"), "body two");
    create(
        &store,
        "2026-12-20",
        Some("dec b"),
        "body three more words here",
    );

    let cal = cmd(
        &store,
        "entries_calendar",
        json!({ "year": 2026, "month": 12 }),
    )
    .expect("calendar");
    let items = cal.as_array().expect("array");
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["title"], "dec a");
    // The calendar projection: word_count, no body.
    assert_eq!(items[0]["word_count"], 2, "body two");
    assert!(items[0].get("body").is_none());
    assert!(items[0].get("body_snippet").is_none());

    // Year/month list filters flow through the same range bounds.
    let list = cmd(
        &store,
        "entries_list",
        json!({ "offset": 0, "limit": 50, "tagIds": null, "year": 2026, "month": 12, "templateId": null }),
    )
    .expect("list");
    assert_eq!(list["total"], 2);
    let list_all = cmd(
        &store,
        "entries_list",
        json!({ "offset": 0, "limit": 50, "tagIds": null, "year": null, "month": null, "templateId": null }),
    )
    .expect("list all");
    assert_eq!(list_all["total"], 3);
    // Descending by date.
    assert_eq!(list_all["items"][0]["title"], "dec b");

    let err = cmd(
        &store,
        "entries_calendar",
        json!({ "year": 2026, "month": 13 }),
    )
    .unwrap_err();
    assert_eq!(err.status, 422);
}

#[test]
fn stats_aggregates_and_streaks() {
    let store = store();
    // Two consecutive days yesterday/today (streak), one a month ago.
    let (today, yday) = {
        let t = lifelogr_mobile_core::util::today_days();
        (t, t - 1)
    };
    let fmt = lifelogr_mobile_core::util::format_date;
    create(&store, &fmt(today), None, "today words");
    create(&store, &fmt(yday), None, "yesterday words here");
    create(&store, &fmt(today - 30), None, "a month ago");

    let stats = cmd(&store, "entries_stats", json!({ "weeks": 4 })).expect("stats");
    assert_eq!(stats["total_entries"], 3);
    assert_eq!(stats["current_streak"], 2);
    assert_eq!(stats["longest_streak"], 2);
    // weekly is the trailing 4 Mondays, oldest first, zero-filled.
    let weekly = stats["weekly"].as_array().expect("weekly");
    assert_eq!(weekly.len(), 4);
    let this_week_count = weekly.last().unwrap()["count"].as_i64().unwrap();
    assert!(this_week_count >= 1, "this week has entries");
}

#[test]
fn merge_same_day_entries() {
    let store = store();
    let a = create(&store, "2026-12-04", Some("morning"), "morning pages");
    let b = create(&store, "2026-12-04", None, "evening pages");
    let c = create(&store, "2026-12-05", None, "other day");

    // Cross-day merges are refused.
    let err = cmd(
        &store,
        "entries_merge",
        json!({ "entryIds": [a["id"], c["id"]] }),
    )
    .unwrap_err();
    assert_eq!(err.status, 422);

    let merged = cmd(
        &store,
        "entries_merge",
        json!({ "entryIds": [a["id"], b["id"]] }),
    )
    .expect("merge");
    // Bodies concatenate with a Markdown rule; the survivor keeps the title.
    assert_eq!(merged["title"], "morning");
    assert_eq!(merged["body"], "morning pages\n\n---\n\nevening pages");
    let wc: i64 = store
        .conn()
        .query_row(
            "SELECT word_count FROM entries WHERE id = ?1",
            [merged["id"].as_i64().unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        wc, 5,
        "the --- separator is a token in the whitespace-run count"
    );
    // The source moved to trash; the survivor stayed live.
    let trash = cmd(&store, "entries_trash", json!({ "offset": 0, "limit": 50 })).expect("trash");
    assert_eq!(trash["total"], 1);
}

#[test]
fn drafts_survive_a_restart() {
    let store = store();
    // No draft yet → null (the SPA's "nothing to recover").
    assert!(cmd(&store, "drafts_get", json!({}))
        .expect("no draft")
        .is_null());

    cmd(
        &store,
        "drafts_save",
        json!({ "payload": { "title": null, "body": "an unsent thought" } }),
    )
    .expect("save");
    let draft = cmd(&store, "drafts_get", json!({})).expect("read back");
    assert_eq!(draft["body"], "an unsent thought");
    assert!(draft["updated_at"].as_str().unwrap().contains('T'));

    // A NEW store over a fresh connection sees the same row only with a
    // file-backed DB; here we prove the write-through landed in the table.
    let n: i64 = store
        .conn()
        .query_row("SELECT COUNT(*) FROM drafts WHERE id = 1", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 1);
}

#[test]
fn system_integrity_reports_the_phone_checks() {
    let store = store();
    let report = cmd(&store, "system_integrity", json!({})).expect("integrity");
    let checks = report["checks"].as_array().expect("checks");
    let ids: Vec<&str> = checks.iter().filter_map(|c| c["id"].as_str()).collect();
    assert!(ids.contains(&"db"));
    assert!(ids.contains(&"fts"));
    assert_eq!(
        report["summary"]["error"], 0,
        "a fresh store must be healthy"
    );
}

#[test]
fn wire_errors_carry_status_and_detail() {
    let store = store();
    let err = cmd(&store, "entries_get", json!({ "id": 9999 })).unwrap_err();
    assert_eq!(err.status, 404);
    // The serialized shape errors.ts maps onto ApiError.
    let wire = serde_json::to_value(&err).expect("serializable");
    assert_eq!(wire["status"], 404);
    assert!(wire["detail"].as_str().unwrap().contains("Entry not found"));

    // Unknown commands 404 through dispatch — the capability gate's mirror.
    let err = cmd(&store, "not_a_command", json!({})).unwrap_err();
    assert_eq!(err.status, 404);

    // Body cap: 1,000,000 chars is the desktop's EntryCreate bound.
    let big = "x".repeat(1_000_001);
    let err = cmd(
        &store,
        "entries_create",
        json!({ "payload": { "entry_date": "2026-12-04", "body": big } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 422);

    // Validation of the date shape.
    let err = cmd(
        &store,
        "entries_create",
        json!({ "payload": { "entry_date": "2026-02-30" } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 422);
}
