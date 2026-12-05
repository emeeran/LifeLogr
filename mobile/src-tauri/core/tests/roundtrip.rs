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

    // user_version stamped by the migration policy (v2 = the Phase E
    // media_files bookkeeping table; v3/v4 = the FTS encrypt/decrypt
    // trigger fixes).
    let version: i64 = store
        .conn()
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .expect("user_version readable");
    assert_eq!(version, 4);
    let media_files: i64 = store
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'media_files'",
            [],
            |r| r.get(0),
        )
        .expect("media_files readable");
    assert_eq!(media_files, 1, "the v2 media transfer table exists");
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

// ---------------------------------------------------------------------------
// PR #29 review regressions
// ---------------------------------------------------------------------------

#[test]
fn merge_does_not_leak_unrelated_same_day_tags() {
    let store = store();
    let a = create(&store, "2026-12-04", Some("a"), "body a");
    let b = create(&store, "2026-12-04", None, "body b");
    let c = create(&store, "2026-12-04", Some("unrelated"), "body c");
    {
        // Raw SQL seeding needs the guard; create() above must NOT run
        // inside it (it locks the store itself).
        let conn = store.conn();
        conn.execute(
            "INSERT INTO tags (name, is_tracker, uuid) VALUES ('mine', 0, lower(hex(randomblob(16))))",
            [],
        )
        .expect("tag a");
        conn.execute(
            "INSERT INTO tags (name, is_tracker, uuid) VALUES ('theirs', 0, lower(hex(randomblob(16))))",
            [],
        )
        .expect("tag b");
        conn.execute(
            "INSERT INTO entry_tags (entry_id, tag_id, uuid) VALUES (?1, 1, lower(hex(randomblob(16))))",
            [a["id"].as_i64().unwrap()],
        )
        .expect("tag on a");
        conn.execute(
            "INSERT INTO entry_tags (entry_id, tag_id, uuid) VALUES (?1, 2, lower(hex(randomblob(16))))",
            [c["id"].as_i64().unwrap()],
        )
        .expect("tag on c");
    }

    let merged = cmd(
        &store,
        "entries_merge",
        json!({ "entryIds": [a["id"], b["id"]] }),
    )
    .expect("merge");
    let tag_names: Vec<&str> = merged["tags"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(
        tag_names,
        vec!["mine"],
        "only the merged entries' tags union onto the survivor"
    );
}

#[test]
fn search_falls_back_to_like_on_zero_fts_hits() {
    let store = store();
    create(
        &store,
        "2026-12-04",
        Some("Chai"),
        "Drank masala chai today",
    );

    // "cha" matches no FTS token (not a whole word) — the desktop contract
    // falls back to ILIKE, which finds the substring.
    let hits = cmd(
        &store,
        "entries_search",
        json!({ "q": "cha", "offset": 0, "limit": 20 }),
    )
    .expect("search");
    assert_eq!(
        hits["total"], 1,
        "partial-word queries must find substring matches"
    );
    assert_eq!(hits["items"][0]["title"], "Chai");
}

#[test]
fn update_preserves_tracker_readings_and_dedups_tag_ids() {
    let store = store();
    let e = create(&store, "2026-12-04", Some("t"), "body");
    let id = e["id"].as_i64().unwrap();
    {
        let conn = store.conn();
        conn.execute(
            "INSERT INTO tags (name, is_tracker, uuid) VALUES ('mood', 1, lower(hex(randomblob(16))))",
            [],
        )
        .expect("tracker tag");
        conn.execute(
            "INSERT INTO entry_tags (entry_id, tag_id, tracking_value, uuid) \
             VALUES (?1, 1, '7/10', lower(hex(randomblob(16))))",
            [id],
        )
        .expect("tracker reading");
    }

    // An ordinary save that RETAINS the tag must not erase the reading; a
    // duplicated id in the payload must not fail the junction PK.
    let updated = cmd(
        &store,
        "entries_update",
        json!({ "id": id, "payload": { "body": "new body", "tag_ids": [1, 1] } }),
    )
    .expect("update");
    let reading: String = store
        .conn()
        .query_row(
            "SELECT tracking_value FROM entry_tags WHERE entry_id = ?1 AND tag_id = 1",
            [id],
            |r| r.get(0),
        )
        .expect("reading survives");
    assert_eq!(reading, "7/10");
    assert_eq!(updated["tags"].as_array().unwrap().len(), 1);

    // Removing the tag does clear the association.
    cmd(
        &store,
        "entries_update",
        json!({ "id": id, "payload": { "tag_ids": [] } }),
    )
    .expect("update clears");
    let n: i64 = store
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM entry_tags WHERE entry_id = ?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 0);
}

#[test]
fn encrypted_entries_report_zero_words_in_calendar() {
    let store = store();
    let e = create(&store, "2026-12-04", None, "words words words");
    {
        let conn = store.conn();
        conn.execute(
            "UPDATE entries SET is_encrypted = 1, word_count = 3 WHERE id = ?1",
            [e["id"].as_i64().unwrap()],
        )
        .expect("encrypt");
    }

    let cal = cmd(
        &store,
        "entries_calendar",
        json!({ "year": 2026, "month": 12 }),
    )
    .expect("cal");
    assert_eq!(cal[0]["word_count"], 0, "ciphertext is not words");
}

#[test]
fn purge_clears_task_links_to_the_entry() {
    let store = store();
    let e = create(&store, "2026-12-04", Some("t"), "body");
    let id = e["id"].as_i64().unwrap();
    {
        let conn = store.conn();
        conn.execute(
            "INSERT INTO tasks (title, status, priority, position, linked_entity_type, linked_entity_id, uuid) \
             VALUES ('linked task', 'todo', 'normal', 0.0, 'entry', ?1, lower(hex(randomblob(16))))",
            [id],
        )
        .expect("linked task");
    }

    cmd(&store, "entries_delete", json!({ "id": id })).expect("delete");
    cmd(&store, "entries_purge", json!({ "id": id })).expect("purge");
    let link: (Option<String>, Option<i64>) = store
        .conn()
        .query_row(
            "SELECT linked_entity_type, linked_entity_id FROM tasks",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .expect("task row");
    assert_eq!(link, (None, None), "the polymorphic link must not dangle");
}

#[test]
fn trash_empty_clears_task_links_too() {
    let store = store();
    let e = create(&store, "2026-12-04", Some("t"), "body");
    let id = e["id"].as_i64().unwrap();
    {
        let conn = store.conn();
        conn.execute(
            "INSERT INTO tasks (title, status, priority, position, linked_entity_type, linked_entity_id, uuid) \
             VALUES ('linked task', 'todo', 'normal', 0.0, 'entry', ?1, lower(hex(randomblob(16))))",
            [id],
        )
        .expect("linked task");
    }
    cmd(&store, "entries_delete", json!({ "id": id })).expect("delete");
    let emptied = cmd(&store, "entries_trash_empty", json!({})).expect("empty");
    assert_eq!(emptied["purged"], 1);
    let link: (Option<String>, Option<i64>) = store
        .conn()
        .query_row(
            "SELECT linked_entity_type, linked_entity_id FROM tasks",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .expect("task row");
    assert_eq!(link, (None, None));
}

#[test]
fn unpadded_dates_are_stored_canonically() {
    let store = store();
    let e = create(&store, "2026-12-4", None, "body");
    assert_eq!(e["entry_date"], "2026-12-04", "stored form is zero-padded");
    // And the calendar range query finds it.
    let cal = cmd(
        &store,
        "entries_calendar",
        json!({ "year": 2026, "month": 12 }),
    )
    .expect("cal");
    assert_eq!(cal.as_array().unwrap().len(), 1);
}

#[test]
fn merge_prefers_nonempty_titles_and_orders_chronologically() {
    let store = store();
    // Created out of selection order: b is older (lower created_at tie is
    // broken by id — insert order), a has an EMPTY title, b has the real one.
    let b = create(&store, "2026-12-04", Some("real title"), "older body");
    let a = create(&store, "2026-12-04", Some(""), "newer body");

    let merged = cmd(
        &store,
        "entries_merge",
        // Deliberately reversed: the caller's id order must not drive the
        // merge's chronology (earliest created_at survives).
        json!({ "entryIds": [a["id"], b["id"]] }),
    )
    .expect("merge");
    assert_eq!(merged["title"], "real title", "an empty title must not win");
    // Bodies concatenate chronologically: b (older) first.
    assert_eq!(merged["body"], "older body\n\n---\n\nnewer body");
    // The survivor is b — the earliest created row.
    assert_eq!(merged["id"], b["id"]);
}

#[test]
fn drafts_survive_a_real_restart() {
    // A file-backed store: save, DROP the store entirely, reopen the same
    // file — the draft must come back (the in-memory test proved nothing).
    let dir = std::env::temp_dir().join(format!("lifelogr-draft-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("temp dir");
    let db = dir.join("lifelogr.db");
    {
        let store = Store::open(&db).expect("open");
        cmd(
            &store,
            "drafts_save",
            json!({ "payload": { "title": null, "body": "an unsent thought" } }),
        )
        .expect("save");
    }
    {
        let store = Store::open(&db).expect("reopen");
        let draft = cmd(&store, "drafts_get", json!({})).expect("read back");
        assert_eq!(draft["body"], "an unsent thought");
    }
    std::fs::remove_dir_all(&dir).ok();
}

// ---------------------------------------------------------------------------
// Tags + templates (the commands the journal editor's chip row, inline `#`
// autocomplete and composer picker hit — the "tag missing / templates
// missing" fixes).
// ---------------------------------------------------------------------------

#[test]
fn tags_tree_shapes_and_counts() {
    let store = store();
    // Two roots, one child; an entry tagged with the child (live) and one
    // soft-deleted entry tagged with a root (must NOT count).
    let live = create(&store, "2026-12-04", None, "live");
    let trashed = create(&store, "2026-12-03", None, "gone");
    let (root_id, child_id) = {
        let conn = store.conn();
        conn.execute(
            "INSERT INTO tags (uuid, name, parent_id, is_tracker) VALUES (lower(hex(randomblob(16))), 'mood', NULL, 0)",
            [],
        )
        .expect("root");
        let root_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO tags (uuid, name, parent_id, is_tracker) VALUES (lower(hex(randomblob(16))), 'calm', ?1, 0)",
            [root_id],
        )
        .expect("child");
        let child_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO entry_tags (entry_id, tag_id, uuid) VALUES (?1, ?2, lower(hex(randomblob(16))))",
            rusqlite::params![live["id"].as_i64().unwrap(), child_id],
        )
        .expect("assoc live");
        conn.execute(
            "INSERT INTO entry_tags (entry_id, tag_id, uuid) VALUES (?1, ?2, lower(hex(randomblob(16))))",
            rusqlite::params![trashed["id"].as_i64().unwrap(), root_id],
        )
        .expect("assoc trashed");
        (root_id, child_id)
    };
    cmd(&store, "entries_delete", json!({ "id": trashed["id"] })).expect("delete");

    let tree = cmd(&store, "tags_list", json!({})).expect("tree");
    let roots = tree.as_array().unwrap();
    assert_eq!(roots.len(), 1, "one root");
    assert_eq!(roots[0]["id"], json!(root_id));
    assert_eq!(roots[0]["name"], "mood");
    // entry_count counts LIVE entries only.
    assert_eq!(
        roots[0]["entry_count"], 0,
        "the trashed entry does not count"
    );
    // Children are nested TagBrief.
    let children = roots[0]["children"].as_array().unwrap();
    assert_eq!(children.len(), 1);
    assert_eq!(children[0]["id"], json!(child_id));
    assert_eq!(children[0]["name"], "calm");
    assert!(children[0].get("parent_id").is_none(), "TagBrief shape");
}

#[test]
fn tags_create_duplicate_rename_delete() {
    let store = store();

    let made = cmd(
        &store,
        "tags_create",
        json!({ "payload": { "name": "coffee", "parent_id": null } }),
    )
    .expect("create");
    assert_eq!(made["name"], "coffee");
    assert_eq!(made["children"].as_array().unwrap().len(), 0);
    assert_eq!(made["entry_count"], 0);

    // Case-insensitive duplicate → 409 (the SPA treats this as harmless).
    let err = cmd(
        &store,
        "tags_create",
        json!({ "payload": { "name": "COFFEE" } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 409);

    // Rename; a same-name rename is fine, a colliding one 409s. The rename
    // response's entry_count must reflect a LIVE attached entry — the one
    // non-zero count assertion in the suite, so an always-zero regression
    // cannot pass (PR #32 review).
    let attached = create(&store, "2026-12-04", None, "body");
    {
        let conn = store.conn();
        conn.execute(
            "INSERT INTO entry_tags (entry_id, tag_id, uuid) VALUES (?1, ?2, lower(hex(randomblob(16))))",
            rusqlite::params![attached["id"].as_i64().unwrap(), made["id"].as_i64().unwrap()],
        )
        .expect("assoc");
    }
    let renamed = cmd(
        &store,
        "tags_update",
        json!({ "id": made["id"], "payload": { "name": "tea" } }),
    )
    .expect("rename");
    assert_eq!(renamed["name"], "tea");
    assert_eq!(renamed["entry_count"], 1, "a live attached entry counts");

    // Unicode case pairs are duplicates too (SQLite lower() is ASCII-only;
    // the check must fold in Rust).
    cmd(
        &store,
        "tags_create",
        json!({ "payload": { "name": "чай" } }),
    )
    .expect("cyrillic");
    let err = cmd(
        &store,
        "tags_create",
        json!({ "payload": { "name": "ЧАЙ" } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 409, "non-ASCII case pairs are duplicates");
    cmd(
        &store,
        "tags_create",
        json!({ "payload": { "name": "coffee" } }),
    )
    .expect("recreate");
    let err = cmd(
        &store,
        "tags_update",
        json!({ "id": made["id"], "payload": { "name": "Coffee" } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 409);

    // Delete cascades associations (FK) and answers 204-null.
    let id = made["id"].as_i64().unwrap();
    let entry = create(&store, "2026-12-04", None, "body");
    {
        let conn = store.conn();
        conn.execute(
            "INSERT INTO entry_tags (entry_id, tag_id, uuid) VALUES (?1, ?2, lower(hex(randomblob(16))))",
            rusqlite::params![entry["id"].as_i64().unwrap(), id],
        )
        .expect("assoc");
    }
    assert!(cmd(&store, "tags_delete", json!({ "id": id }))
        .expect("delete")
        .is_null());
    let n: i64 = store
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM entry_tags WHERE tag_id = ?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 0, "associations cascade with the tag");
    let err = cmd(&store, "tags_delete", json!({ "id": id })).unwrap_err();
    assert_eq!(err.status, 404);
}

#[test]
fn builtin_templates_seed_and_create() {
    let store = store();
    let list = cmd(&store, "templates_list", json!({})).expect("list");
    let items = list.as_array().unwrap();
    let names: Vec<&str> = items.iter().filter_map(|t| t["name"].as_str()).collect();
    // Desktop parity: the four built-ins seed on first open.
    for expected in [
        "Daily Reflection",
        "Gratitude Journal",
        "Travel Log",
        "Weekly Review",
    ] {
        assert!(names.contains(&expected), "missing builtin {expected}");
    }
    assert!(items.iter().all(|t| t["is_builtin"] == true));
    let daily = items
        .iter()
        .find(|t| t["name"] == "Daily Reflection")
        .unwrap();
    assert!(daily["body"].as_str().unwrap().contains("Grateful for"));
    assert!(daily["created_at"].as_str().unwrap().contains('T'));

    // User templates land with is_builtin false and the full response shape.
    let made = cmd(
        &store,
        "templates_create",
        json!({ "payload": { "name": "Morning pages", "body": "## Stream\n\n" } }),
    )
    .expect("create");
    assert_eq!(made["is_builtin"], false);
    assert_eq!(made["name"], "Morning pages");

    // Validation parity: empty body rejected.
    let err = cmd(
        &store,
        "templates_create",
        json!({ "payload": { "name": "x", "body": "" } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 422);
}

// ---------------------------------------------------------------------------
// Notes / tasks / global search (the Phase C command surface — the Notes,
// Tasks and Search tabs)
// ---------------------------------------------------------------------------

#[test]
fn notes_lifecycle_folders_pages_hashtags() {
    let store = store();

    // Folder rail with counts.
    let folder = cmd(
        &store,
        "notes_folders_create",
        json!({ "payload": { "name": "Research", "color": "#5875F7" } }),
    )
    .expect("folder create");
    let folder_id = folder["id"].as_i64().unwrap();
    assert_eq!(folder["note_count"], 0);
    let folders = cmd(&store, "notes_folders_list", json!({})).expect("folders");
    assert_eq!(folders.as_array().unwrap().len(), 1);

    // Note with hashtag tags (tags-in-text convention) + a page.
    let note = cmd(
        &store,
        "notes_create",
        json!({ "payload": { "title": "Ideas", "body": "Thoughts #idea #spark", "folder_id": folder_id } }),
    )
    .expect("note create");
    let note_id = note["id"].as_i64().unwrap();
    assert_eq!(note["folder_id"], json!(folder_id));
    let tag_names: Vec<&str> = note["tags"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(tag_names, vec!["idea", "spark"], "hashtags become tags");

    let page = cmd(
        &store,
        "notes_pages_create",
        json!({ "noteId": note_id, "payload": { "title": "Tab 2", "body": "page body" } }),
    )
    .expect("page create");
    let page_id = page["id"].as_i64().unwrap();
    let got = cmd(&store, "notes_get", json!({ "id": note_id })).expect("get");
    assert_eq!(got["pages"].as_array().unwrap().len(), 1);
    assert_eq!(got["pages"][0]["title"], "Tab 2");

    // Folder count reflects the live note.
    let folders = cmd(&store, "notes_folders_list", json!({})).expect("folders");
    assert_eq!(folders[0]["note_count"], 1);

    // List: pinned-first, snippet projection, -1 = unfiled.
    cmd(
        &store,
        "notes_set_pinned",
        json!({ "id": note_id, "payload": { "is_pinned": true } }),
    )
    .expect("pin");
    let list = cmd(
        &store,
        "notes_list",
        json!({ "offset": 0, "limit": 50, "folderId": folder_id, "isPinned": null }),
    )
    .expect("list");
    assert_eq!(list["total"], 1);
    assert_eq!(list["items"][0]["is_pinned"], true);
    assert!(list["items"][0].get("body_snippet").is_some());
    assert!(list["items"][0].get("body").is_none());

    // Update: body rewrite re-derives tags.
    let updated = cmd(
        &store,
        "notes_update",
        json!({ "id": note_id, "payload": { "body": "New body #fresh" } }),
    )
    .expect("update");
    let tag_names: Vec<&str> = updated["tags"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(tag_names, vec!["fresh"], "tags re-derive from the new body");
    // While the note is still FILED, the unfiled bucket is empty…
    let unfiled = cmd(
        &store,
        "notes_list",
        json!({ "offset": 0, "limit": 50, "folderId": -1, "isPinned": null }),
    )
    .expect("unfiled list");
    assert_eq!(unfiled["total"], 0, "-1 selects the unfiled bucket");

    // Folder update refuses a self-nesting; delete un-files notes — tested
    // through the REAL path (the note is still filed at delete time, so the
    // folder-delete un-filing is what must make the next assertions pass).
    let err = cmd(
        &store,
        "notes_folders_update",
        json!({ "id": folder_id, "payload": { "parent_id": folder_id } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 409);
    cmd(&store, "notes_folders_delete", json!({ "id": folder_id })).expect("folder delete");
    let got = cmd(&store, "notes_get", json!({ "id": note_id })).expect("survives");
    assert_eq!(got["folder_id"], Value::Null, "delete un-files the note");
    let unfiled = cmd(
        &store,
        "notes_list",
        json!({ "offset": 0, "limit": 50, "folderId": -1, "isPinned": null }),
    )
    .expect("unfiled list");
    assert_eq!(
        unfiled["total"], 1,
        "the un-filed note lands in the -1 bucket"
    );
    let folders = cmd(&store, "notes_folders_list", json!({})).expect("folders");
    assert_eq!(folders.as_array().unwrap().len(), 0, "folder is gone");

    // Trash + restore, page update/delete.
    cmd(&store, "notes_delete", json!({ "id": note_id })).expect("delete");
    let err = cmd(&store, "notes_get", json!({ "id": note_id })).unwrap_err();
    assert_eq!(err.status, 404);
    let restored = cmd(&store, "notes_restore", json!({ "id": note_id })).expect("restore");
    assert_eq!(restored["body"], "New body #fresh");
    let page_up = cmd(
        &store,
        "notes_pages_update",
        json!({ "noteId": note_id, "pageId": page_id, "payload": { "title": "Renamed" } }),
    )
    .expect("page update");
    assert_eq!(page_up["title"], "Renamed");
    cmd(
        &store,
        "notes_pages_delete",
        json!({ "noteId": note_id, "pageId": page_id }),
    )
    .expect("page delete");
    let got = cmd(&store, "notes_get", json!({ "id": note_id })).expect("get");
    assert_eq!(got["pages"].as_array().unwrap().len(), 0);
}

#[test]
fn tasks_tree_kanban_reorder_and_subtree_trash() {
    let store = store();

    let root = cmd(
        &store,
        "tasks_create",
        json!({ "payload": { "title": "Ship sync", "priority": "high" } }),
    )
    .expect("root");
    let root_id = root["id"].as_i64().unwrap();
    assert_eq!(root["status"], "todo");
    assert_eq!(root["position"], 0.0);

    let child = cmd(
        &store,
        "tasks_create",
        json!({ "payload": { "title": "Write engine", "parent_id": root_id } }),
    )
    .expect("child");
    let child_id = child["id"].as_i64().unwrap();
    let grandchild = cmd(
        &store,
        "tasks_create",
        json!({ "payload": { "title": "PBKDF2 pairing", "parent_id": child_id } }),
    )
    .expect("grandchild");
    let gc_id = grandchild["id"].as_i64().unwrap();

    // Status transitions manage completed_at.
    let done = cmd(
        &store,
        "tasks_update",
        json!({ "id": child_id, "payload": { "status": "done" } }),
    )
    .expect("done");
    assert!(done["completed_at"].as_str().is_some());
    let undone = cmd(
        &store,
        "tasks_update",
        json!({ "id": child_id, "payload": { "status": "in_progress" } }),
    )
    .expect("undone");
    assert_eq!(undone["completed_at"], Value::Null);

    // Reparent into own subtree → 409.
    let err = cmd(
        &store,
        "tasks_update",
        json!({ "id": root_id, "payload": { "parent_id": gc_id } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 409);

    // Reorder: batch with cycle → all-or-nothing rejection.
    let err = cmd(
        &store,
        "tasks_reorder",
        json!({ "items": [ { "id": root_id, "parent_id": gc_id, "position": 0.0 } ] }),
    )
    .unwrap_err();
    assert_eq!(err.status, 409);
    // A cycle formed INSIDE the batch (A→B plus B→A) is also caught, even
    // though every edge is individually valid against the stored tree.
    let err = cmd(
        &store,
        "tasks_reorder",
        json!({
            "items": [
                { "id": child_id, "parent_id": gc_id, "position": 0.0 },
                { "id": gc_id, "parent_id": child_id, "position": 0.0 },
            ]
        }),
    )
    .unwrap_err();
    assert_eq!(err.status, 409);
    // The rejected batch mutated nothing.
    let after = cmd(&store, "tasks_get", json!({ "id": child_id })).expect("child");
    assert_eq!(
        after["parent_id"],
        json!(root_id),
        "rejected batch does not mutate"
    );
    // Valid batch applies.
    let applied = cmd(
        &store,
        "tasks_reorder",
        json!({ "items": [ { "id": root_id, "parent_id": null, "position": 2.5 } ] }),
    )
    .expect("reorder");
    assert_eq!(applied["reordered"], 1);

    // List filters.
    let all = cmd(
        &store,
        "tasks_list",
        json!({ "status": null, "includeDone": null, "includeDeleted": null }),
    )
    .expect("list");
    assert_eq!(all.as_array().unwrap().len(), 3);
    let todo_only = cmd(
        &store,
        "tasks_list",
        json!({ "status": "todo", "includeDone": null, "includeDeleted": null }),
    )
    .expect("todo");
    assert_eq!(todo_only.as_array().unwrap().len(), 2);

    // Soft delete takes the whole subtree; restore does not resurrect
    // branches deleted separately.
    cmd(&store, "tasks_delete", json!({ "id": root_id })).expect("delete root");
    // The grandchild went with the subtree: the LIST (live-only) hides it,
    // and GET (desktop contract: "including soft-deleted rows") still
    // returns it flagged — that's what trash views need.
    let live = cmd(
        &store,
        "tasks_list",
        json!({ "status": null, "includeDone": null, "includeDeleted": null }),
    )
    .expect("live list");
    assert_eq!(
        live.as_array().unwrap().len(),
        0,
        "the subtree is gone from the live list"
    );
    let trashed =
        cmd(&store, "tasks_get", json!({ "id": gc_id })).expect("soft-deleted row readable");
    assert_eq!(
        trashed["is_deleted"], true,
        "GET keeps soft-deleted rows (trash needs them)"
    );
    // The trash list (includeDeleted) surfaces soft-deleted rows.
    let trash = cmd(
        &store,
        "tasks_list",
        json!({ "status": null, "includeDone": true, "includeDeleted": true }),
    )
    .expect("trash list");
    assert_eq!(trash.as_array().unwrap().len(), 3, "trash rows are visible");
    assert!(trash[0]["is_deleted"] == true, "rows are flagged deleted");

    // Restore the child alone: its own subtree (the grandchild) AND the
    // ancestor chain (the root) come back with it — delete removed the
    // subtree, restore is lossless for it; ancestors return so the branch
    // is reachable.
    let restored = cmd(&store, "tasks_restore", json!({ "id": child_id })).expect("restore");
    assert_eq!(restored["title"], "Write engine");
    let all = cmd(
        &store,
        "tasks_list",
        json!({ "status": null, "includeDone": true, "includeDeleted": false }),
    )
    .expect("live after restore");
    assert_eq!(
        all.as_array().unwrap().len(),
        3,
        "restored task brings its subtree and ancestors back live"
    );

    // Sibling branches deleted separately are NOT resurrected.
    let root2 = cmd(
        &store,
        "tasks_create",
        json!({ "payload": { "title": "Sibling A", "parent_id": root_id } }),
    )
    .expect("sibling A");
    let root2_id = root2["id"].as_i64().unwrap();
    let sibling_b = cmd(
        &store,
        "tasks_create",
        json!({ "payload": { "title": "Sibling B", "parent_id": root_id } }),
    )
    .expect("sibling B");
    let sb_id = sibling_b["id"].as_i64().unwrap();
    cmd(&store, "tasks_delete", json!({ "id": root2_id })).expect("delete A");
    cmd(&store, "tasks_delete", json!({ "id": sb_id })).expect("delete B");
    cmd(&store, "tasks_restore", json!({ "id": root2_id })).expect("restore A");
    let a = cmd(&store, "tasks_get", json!({ "id": root2_id })).expect("A live");
    assert_eq!(a["is_deleted"], false);
    let b = cmd(&store, "tasks_get", json!({ "id": sb_id })).expect("B stays trashed");
    assert_eq!(b["is_deleted"], true, "sibling branches stay deleted");
}

#[test]
fn global_search_covers_entries_and_notes() {
    let store = store();
    create(
        &store,
        "2026-12-04",
        Some("Chai log"),
        "Drank masala chai today",
    );
    cmd(
        &store,
        "notes_create",
        json!({ "payload": { "title": "Chai recipe", "body": "Steep the chai leaves #tea" } }),
    )
    .expect("note");
    // A row that matches NEITHER the FTS query nor the LIKE pattern: a
    // search that ignored `q` and returned everything must fail here.
    cmd(
        &store,
        "notes_create",
        json!({ "payload": { "title": "Grocery list", "body": "Milk and eggs" } }),
    )
    .expect("nonmatching note");
    create(&store, "2026-12-03", Some("Gym log"), "Leg day");

    let hits = cmd(
        &store,
        "search_all",
        json!({ "q": "chai", "offset": 0, "limit": 30, "mode": "keyword" }),
    )
    .expect("search");
    let items = hits["items"].as_array().unwrap();
    let types: Vec<&str> = items.iter().filter_map(|i| i["type"].as_str()).collect();
    assert!(types.contains(&"entry"), "entries are covered");
    assert!(types.contains(&"note"), "notes are covered");
    assert_eq!(
        items.len(),
        2,
        "nonmatching rows are excluded (count {types:?})"
    );
    assert!(
        items
            .iter()
            .all(|i| i["title"] != json!("Grocery list") && i["title"] != json!("Gym log")),
        "nonmatching rows are excluded"
    );
    let note_item = items.iter().find(|i| i["type"] == "note").unwrap();
    assert_eq!(note_item["title"], "Chai recipe");
    assert!(note_item["snippet"].as_str().unwrap().contains("chai"));
    let entry_item = items.iter().find(|i| i["type"] == "entry").unwrap();
    assert_eq!(entry_item["entry_date"], "2026-12-04");

    // Semantic mode is honestly 501 until Phase H.
    let err = cmd(
        &store,
        "search_all",
        json!({ "q": "chai", "offset": 0, "limit": 30, "mode": "semantic" }),
    )
    .unwrap_err();
    assert_eq!(err.status, 501);
    // Hybrid — the SPA's DEFAULT mode — degrades to the keyword layout
    // instead of erroring (embeddings land in Phase H).
    let hybrid = cmd(
        &store,
        "search_all",
        json!({ "q": "chai", "offset": 0, "limit": 30, "mode": "hybrid" }),
    )
    .expect("hybrid search");
    assert!(!hybrid["items"].as_array().unwrap().is_empty());
    assert!(hybrid["total"].as_i64().unwrap() >= 2);

    // A partial-word query falls back to LIKE on the notes side (desktop
    // parity: only the note search has the ILIKE fallback).
    let partial = cmd(
        &store,
        "search_all",
        json!({ "q": "recip", "offset": 0, "limit": 30, "mode": "keyword" }),
    )
    .expect("partial");
    let partial_types: Vec<&str> = partial["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|i| i["type"].as_str())
        .collect();
    assert!(
        partial_types.contains(&"note"),
        "substring matches find the note"
    );
}

#[test]
fn notes_nesting_inherits_folder_and_reparents_children() {
    let store = store();
    let folder_a = cmd(
        &store,
        "notes_folders_create",
        json!({ "payload": { "name": "A" } }),
    )
    .expect("folder A");
    let fa = folder_a["id"].as_i64().unwrap();
    let folder_b = cmd(
        &store,
        "notes_folders_create",
        json!({ "payload": { "name": "B" } }),
    )
    .expect("folder B");
    let fb = folder_b["id"].as_i64().unwrap();

    let parent = cmd(
        &store,
        "notes_create",
        json!({ "payload": { "title": "Parent", "body": "p", "folder_id": fa } }),
    )
    .expect("parent");
    let pid = parent["id"].as_i64().unwrap();

    // A nested note ALWAYS lands in its parent's notebook — even when a
    // (different) folder_id is supplied.
    let child = cmd(
        &store,
        "notes_create",
        json!({
            "payload": { "title": "Child", "body": "c", "parent_note_id": pid, "folder_id": fb }
        }),
    )
    .expect("child");
    let cid = child["id"].as_i64().unwrap();
    assert_eq!(
        child["folder_id"],
        json!(fa),
        "a nested note inherits its parent's notebook, supplied folder or not"
    );

    // Reparenting via update moves the note into the new parent's notebook.
    let other = cmd(
        &store,
        "notes_create",
        json!({ "payload": { "title": "Other", "body": "o", "folder_id": fb } }),
    )
    .expect("other");
    let oid = other["id"].as_i64().unwrap();
    let moved = cmd(
        &store,
        "notes_update",
        json!({ "id": cid, "payload": { "parent_note_id": oid } }),
    )
    .expect("move");
    assert_eq!(
        moved["folder_id"],
        json!(fb),
        "reparenting moves the notebook"
    );
    assert_eq!(moved["parent_note_id"], json!(oid));

    // clear_parent_note detaches (a bare null parent means "unset").
    let detached = cmd(
        &store,
        "notes_update",
        json!({ "id": cid, "payload": { "clear_parent_note": true } }),
    )
    .expect("detach");
    assert_eq!(detached["parent_note_id"], Value::Null);

    // Soft-deleting a parent re-parents its children into its slot, so
    // they stay live and reachable.
    cmd(
        &store,
        "notes_update",
        json!({ "id": cid, "payload": { "parent_note_id": pid } }),
    )
    .expect("re-nest");
    cmd(&store, "notes_delete", json!({ "id": pid })).expect("delete parent");
    // notes_get 404s soft-deleted rows, so a successful GET IS the
    // liveness proof for the child.
    let orphan = cmd(&store, "notes_get", json!({ "id": cid })).expect("child survives");
    assert_eq!(
        orphan["parent_note_id"],
        Value::Null,
        "the child was promoted into the deleted note's slot"
    );
    assert_eq!(orphan["folder_id"], json!(fa), "the child keeps its folder");
}

#[test]
fn hashtags_match_the_desktop_regex() {
    let store = store();
    // Punctuation ends a token; a preceding word character kills the match
    // (desktop: `(?<![\w-])#([\w-]+)`).
    let note = cmd(
        &store,
        "notes_create",
        json!({
            "payload": {
                "title": "Tags",
                "body": "first #alpha, then #beta. mid-word#nope #gamma-stop #"
            }
        }),
    )
    .expect("note");
    let tag_names: Vec<&str> = note["tags"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(
        tag_names,
        vec!["alpha", "beta", "gamma-stop"],
        "punctuation ends a tag, hyphens stay part of it, no bare-# or mid-word matches"
    );
}

#[test]
fn task_updates_move_links_and_caps() {
    let store = store();
    let task = cmd(
        &store,
        "tasks_create",
        json!({ "payload": { "title": "T" } }),
    )
    .expect("task");
    let tid = task["id"].as_i64().unwrap();

    // The linked-entity pair moves together: one half alone is a 422.
    let err = cmd(
        &store,
        "tasks_update",
        json!({ "id": tid, "payload": { "linked_entity_type": "entry" } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 422);
    let both = cmd(
        &store,
        "tasks_update",
        json!({
            "id": tid,
            "payload": { "linked_entity_type": "entry", "linked_entity_id": 7 }
        }),
    )
    .expect("pair set");
    assert_eq!(both["linked_entity_type"], "entry");
    assert_eq!(both["linked_entity_id"], json!(7));

    // A moved task lands at the END of its new sibling group (the position
    // is service-managed on reparent, never a stale sibling slot).
    let other_root = cmd(
        &store,
        "tasks_create",
        json!({ "payload": { "title": "R" } }),
    )
    .expect("other root");
    let orid = other_root["id"].as_i64().unwrap();
    cmd(
        &store,
        "tasks_create",
        json!({ "payload": { "title": "R1", "parent_id": orid } }),
    )
    .expect("first child");
    let moved = cmd(
        &store,
        "tasks_update",
        json!({ "id": tid, "payload": { "parent_id": orid } }),
    )
    .expect("move under R");
    assert_eq!(moved["parent_id"], json!(orid));
    assert!(
        moved["position"].as_f64().unwrap() >= 1.0,
        "reparented task gets an end-of-group position"
    );
}

#[test]
fn pages_reject_oversized_bodies() {
    let store = store();
    let note = cmd(
        &store,
        "notes_create",
        json!({ "payload": { "title": "N", "body": "b" } }),
    )
    .expect("note");
    let nid = note["id"].as_i64().unwrap();
    let huge = "x".repeat(1_000_001);
    let err = cmd(
        &store,
        "notes_pages_create",
        json!({ "noteId": nid, "payload": { "title": "Big", "body": huge } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 422, "page bodies carry the 1M cap too");
}

#[test]
fn search_results_carry_rank_updated_at_and_centered_snippets() {
    let store = store();
    create(
        &store,
        "2026-12-04",
        Some("Chai log"),
        "Drank masala chai today",
    );
    cmd(
        &store,
        "notes_create",
        json!({ "payload": { "title": "Chai recipe", "body": "Steep the chai leaves" } }),
    )
    .expect("note");
    let hits = cmd(
        &store,
        "search_all",
        json!({ "q": "chai", "offset": 0, "limit": 30, "mode": "keyword" }),
    )
    .expect("search");
    let note_item = hits["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["type"] == "note")
        .expect("note hit");
    assert!(
        note_item["updated_at"].as_str().is_some(),
        "note results carry updated_at"
    );
    assert!(
        note_item["rank"].as_f64().is_some(),
        "FTS hits carry a real bm25 rank"
    );
    // A long body's snippet is centred on the match, not the leading edge.
    let long_body = format!("{}chai brews here{}", "a".repeat(500), "b".repeat(500));
    cmd(
        &store,
        "notes_create",
        json!({ "payload": { "title": "Long", "body": long_body } }),
    )
    .expect("long note");
    let centered = cmd(
        &store,
        "search_all",
        json!({ "q": "brews", "offset": 0, "limit": 30, "mode": "keyword" }),
    )
    .expect("centered search");
    let item = centered["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["type"] == "note")
        .expect("long note hit");
    let snippet = item["snippet"].as_str().unwrap();
    assert!(
        snippet.contains("chai brews here"),
        "the snippet is centred on the match: {snippet}"
    );
    assert!(snippet.starts_with('…'), "leading context is ellipsised");
}
