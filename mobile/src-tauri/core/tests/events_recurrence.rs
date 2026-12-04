//! Events — the recurrence-expansion port pinned against the desktop's
//! `backend/tests/unit/test_event_recurrence.py` cases (Phase F1), plus the
//! command-surface round-trips (CRUD, PATCH null-vs-absent, trash).

use chrono::NaiveDate;
use lifelogr_mobile_core::commands::dispatch;
use lifelogr_mobile_core::commands::events::{expand_occurrences, ExpansionEvent};
use lifelogr_mobile_core::{Store, WireError};
use serde_json::{json, Value};

fn store() -> Store {
    Store::open_in_memory().expect("store opens")
}

fn cmd(store: &Store, command: &str, args: Value) -> Result<Value, WireError> {
    dispatch(store, command, &args)
}

fn make_event(
    recurrence: Option<&str>,
    start: &str,
    end: Option<&str>,
    interval: i64,
    weekdays: Option<&str>,
    until: Option<&str>,
) -> ExpansionEvent {
    ExpansionEvent {
        id: 1,
        title: "E".into(),
        color: None,
        all_day: false,
        start: chrono::NaiveDateTime::parse_from_str(start, "%Y-%m-%d %H:%M").unwrap(),
        end: end.map(|e| chrono::NaiveDateTime::parse_from_str(e, "%Y-%m-%d %H:%M").unwrap()),
        recurrence: recurrence.map(str::to_string),
        interval,
        weekdays: weekdays.map(str::to_string),
        until: until.map(|u| NaiveDate::parse_from_str(u, "%Y-%m-%d").unwrap()),
    }
}

/// The desktop's `starts()` helper: just the occurrence start times.
fn starts(event: &ExpansionEvent, from: &str, to: &str) -> Vec<String> {
    let ws = chrono::NaiveDateTime::parse_from_str(from, "%Y-%m-%d %H:%M").unwrap();
    let we = chrono::NaiveDateTime::parse_from_str(to, "%Y-%m-%d %H:%M").unwrap();
    expand_occurrences(event, ws, we)
        .into_iter()
        .map(|o| o.start.format("%Y-%m-%d %H:%M").to_string())
        .collect()
}

#[test]
fn expansion_matches_the_desktop_cases() {
    // single_occurrence_inside_window / outside_window_is_empty
    let e = make_event(
        None,
        "2026-06-01 09:00",
        Some("2026-06-01 10:00"),
        1,
        None,
        None,
    );
    assert_eq!(
        starts(&e, "2026-06-01 00:00", "2026-06-08 00:00"),
        vec!["2026-06-01 09:00"]
    );
    assert_eq!(
        starts(&e, "2026-07-01 00:00", "2026-07-08 00:00"),
        Vec::<String>::new()
    );

    // interval_one_yields_each_day
    let e = make_event(Some("daily"), "2026-06-01 09:00", None, 1, None, None);
    assert_eq!(
        starts(&e, "2026-06-01 00:00", "2026-06-04 00:00"),
        vec!["2026-06-01 09:00", "2026-06-02 09:00", "2026-06-03 09:00"]
    );

    // interval_three_steps
    let e = make_event(Some("daily"), "2026-06-01 09:00", None, 3, None, None);
    assert_eq!(
        starts(&e, "2026-06-01 00:00", "2026-06-10 00:00"),
        vec!["2026-06-01 09:00", "2026-06-04 09:00", "2026-06-07 09:00"]
    );

    // weekday_set_expands_within_week (Mon 0 + Thu 3)
    let e = make_event(
        Some("weekly"),
        "2026-06-01 09:00",
        None,
        1,
        Some("0,3"),
        None,
    );
    assert_eq!(
        starts(&e, "2026-06-01 00:00", "2026-06-08 00:00"),
        vec!["2026-06-01 09:00", "2026-06-04 09:00"]
    );

    // weekday_set_ignores_series_weekday (anchor Monday, only Friday)
    let e = make_event(Some("weekly"), "2026-06-01 09:00", None, 1, Some("4"), None);
    assert_eq!(
        starts(&e, "2026-06-01 00:00", "2026-06-08 00:00"),
        vec!["2026-06-05 09:00"]
    );

    // interval_two_skips_alternate_weeks (anchor week 0: Jun 1, 15)
    let e = make_event(Some("weekly"), "2026-06-01 09:00", None, 2, None, None);
    assert_eq!(
        starts(&e, "2026-06-01 00:00", "2026-06-22 00:00"),
        vec!["2026-06-01 09:00", "2026-06-15 09:00"]
    );

    // same_day_next_month
    let e = make_event(Some("monthly"), "2026-01-10 12:00", None, 1, None, None);
    assert_eq!(
        starts(&e, "2026-01-01 00:00", "2026-04-01 00:00"),
        vec!["2026-01-10 12:00", "2026-02-10 12:00", "2026-03-10 12:00"]
    );

    // missing_day_is_skipped_not_clamped (Jan 31 → no Feb drift)
    let e = make_event(Some("monthly"), "2026-01-31 09:00", None, 1, None, None);
    assert_eq!(
        starts(&e, "2026-01-01 00:00", "2026-04-01 00:00"),
        vec!["2026-01-31 09:00", "2026-03-31 09:00"]
    );

    // feb29_skipped_in_non_leap_years
    let e = make_event(Some("yearly"), "2028-02-29 09:00", None, 1, None, None);
    assert_eq!(
        starts(&e, "2028-01-01 00:00", "2031-01-01 00:00"),
        vec!["2028-02-29 09:00"]
    );

    // until_bounds_the_series
    let e = make_event(
        Some("daily"),
        "2026-06-01 09:00",
        None,
        1,
        None,
        Some("2026-06-02"),
    );
    assert_eq!(
        starts(&e, "2026-06-01 00:00", "2026-06-08 00:00"),
        vec!["2026-06-01 09:00", "2026-06-02 09:00"]
    );

    // end_preserved_via_series_duration: every occurrence carries the series'
    // duration as its end.
    let e = make_event(
        Some("weekly"),
        "2026-06-01 09:00",
        Some("2026-06-01 10:30"),
        1,
        None,
        None,
    );
    let occ = expand_occurrences(
        &e,
        chrono::NaiveDateTime::parse_from_str("2026-06-01 00:00", "%Y-%m-%d %H:%M").unwrap(),
        chrono::NaiveDateTime::parse_from_str("2026-06-15 00:00", "%Y-%m-%d %H:%M").unwrap(),
    );
    assert!(occ
        .iter()
        .all(|o| o.end == Some(o.start + chrono::Duration::minutes(90))));
    assert_eq!(occ.len(), 2);
}

#[test]
fn events_command_roundtrip() {
    let store = store();

    // Create with validation: end before start is rejected.
    let err = cmd(
        &store,
        "events_create",
        json!({ "payload": { "title": "Dentist", "start_at": "2026-12-10T09:00:00",
                             "end_at": "2026-12-10T08:00:00" } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 422);

    // weekdays without recurrence is rejected (desktop shape rule).
    let err = cmd(
        &store,
        "events_create",
        json!({ "payload": { "title": "X", "start_at": "2026-12-10T09:00:00", "weekdays": "0,3" } }),
    )
    .unwrap_err();
    assert_eq!(err.status, 422);

    let made = cmd(
        &store,
        "events_create",
        json!({ "payload": {
            "title": "Standup", "start_at": "2026-12-10T09:00",
            "end_at": "2026-12-10T09:30", "color": "#5875F7",
            "recurrence": "weekly", "weekdays": "0,3"
        } }),
    )
    .expect("create");
    let id = made["id"].as_i64().unwrap();
    assert_eq!(made["start_at"], "2026-12-10T09:00:00", "canonical T-form");
    assert_eq!(made["interval"], 1);
    assert!(made["uuid"].as_str().is_some());

    // Occurrences list: Mon + Thu of the window.
    let occ = cmd(
        &store,
        "events_list",
        json!({ "from": "2026-12-07T00:00:00", "to": "2026-12-14T00:00:00" }),
    )
    .expect("list");
    let starts: Vec<&str> = occ
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|o| o["occurrence_start"].as_str())
        .collect();
    // The event starts Thursday Dec 10, so the Mon Dec 7 grid slot
    // precedes DTSTART and is suppressed (RFC 5545 — the unit suite covers
    // the Monday-anchored case).
    assert_eq!(starts, vec!["2026-12-10T09:00:00"]);
    let first = &occ.as_array().unwrap()[0];
    assert_eq!(first["event_id"], id);
    assert_eq!(first["title"], "Standup");
    assert_eq!(first["occurrence_end"], "2026-12-10T09:30:00");

    // PATCH null-vs-absent: explicit null clears end_at; absent leaves it.
    let updated = cmd(
        &store,
        "events_update",
        json!({ "id": id, "payload": { "end_at": null } }),
    )
    .expect("clear end");
    assert_eq!(updated["end_at"], Value::Null);
    let updated = cmd(
        &store,
        "events_update",
        json!({ "id": id, "payload": { "title": "Daily standup", "recurrence": "daily",
                                        "weekdays": null, "interval": 2 } }),
    )
    .expect("switch recurrence");
    assert_eq!(updated["title"], "Daily standup");
    assert_eq!(updated["recurrence"], "daily");
    assert_eq!(
        updated["weekdays"],
        Value::Null,
        "explicit null cleared weekdays"
    );
    assert_eq!(
        updated["end_at"],
        Value::Null,
        "absent end_at stays cleared"
    );

    // Trash / restore.
    cmd(&store, "events_delete", json!({ "id": id })).expect("delete");
    // Desktop get(include_deleted=True): the soft-deleted row stays readable
    // (trash views need it), flagged.
    let got = cmd(&store, "events_get", json!({ "id": id })).expect("soft-deleted readable");
    assert_eq!(got["is_deleted"], true);
    let trash = cmd(&store, "events_trash", json!({})).expect("trash");
    assert_eq!(trash.as_array().unwrap().len(), 1);
    let restored = cmd(&store, "events_restore", json!({ "id": id })).expect("restore");
    assert_eq!(restored["is_deleted"], false);

    // The mutations enqueued outbox ops (Phase F push).
    let outbox: i64 = store
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM sync_outbox WHERE entity = 'events'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(
        outbox >= 5,
        "create + updates + delete + restore enqueued: {outbox}"
    );
}
