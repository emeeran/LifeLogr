//! `notes_backlinks` (`GET /notes/{id}/backlinks`) — mirrors the desktop's
//! `tests/integration/test_notes_backlinks.py` cases against the phone store.

use lifelogr_mobile_core::commands::dispatch;
use lifelogr_mobile_core::{Store, WireError};
use serde_json::{json, Value};

fn store() -> Store {
    Store::open_in_memory().expect("store opens")
}

fn cmd(store: &Store, command: &str, args: Value) -> Result<Value, WireError> {
    dispatch(store, command, &args)
}

fn note(store: &Store, title: Option<&str>, body: &str) -> i64 {
    cmd(
        store,
        "notes_create",
        json!({ "payload": { "title": title, "body": body } }),
    )
    .expect("note create")["id"]
        .as_i64()
        .expect("note id")
}

fn backlink_ids(store: &Store, id: i64) -> Vec<i64> {
    cmd(store, "notes_backlinks", json!({ "id": id }))
        .expect("backlinks")
        .as_array()
        .expect("backlinks is a JSON array")
        .iter()
        .map(|n| n["id"].as_i64().expect("id"))
        .collect()
}

#[test]
fn plain_link_returns_list_item_shape() {
    let s = store();
    let target = note(&s, Some("Project Alpha"), "");
    let src = note(&s, Some("Source"), "See [[Project Alpha]] for details.");
    note(&s, Some("Unrelated"), "Just Project Alpha text, no link.");

    let out = cmd(&s, "notes_backlinks", json!({ "id": target })).expect("backlinks");
    let items = out.as_array().expect("array");
    assert_eq!(items.len(), 1);
    let item = &items[0];
    assert_eq!(item["id"], json!(src));
    assert!(item["body_snippet"]
        .as_str()
        .unwrap()
        .starts_with("See [[Project Alpha]]"));
    assert!(item.get("body").is_none() && item.get("pages").is_none());
    for key in ["title", "tags", "is_pinned", "updated_at", "is_encrypted"] {
        assert!(item.get(key).is_some(), "NoteListItem field {key} missing");
    }
}

#[test]
fn alias_link() {
    let s = store();
    let target = note(&s, Some("Recipes"), "");
    let src = note(&s, Some("Menu"), "Cook from [[Recipes|my recipe book]].");
    assert_eq!(backlink_ids(&s, target), vec![src]);
}

#[test]
fn case_insensitive_and_trimmed_title() {
    let s = store();
    let target = note(&s, Some("  Garden Plan  "), "");
    let src = note(&s, Some("S"), "link: [[garden PLAN]]");
    assert_eq!(backlink_ids(&s, target), vec![src]);
}

#[test]
fn link_inside_page_body() {
    let s = store();
    let target = note(&s, Some("Budget"), "");
    let src = note(&s, Some("Host"), "main body without links");
    cmd(
        &s,
        "notes_pages_create",
        json!({ "noteId": src, "payload": { "title": "Tab", "body": "ref [[Budget]]" } }),
    )
    .expect("page create");
    assert_eq!(backlink_ids(&s, target), vec![src]);
}

#[test]
fn partial_title_does_not_match() {
    let s = store();
    let target = note(&s, Some("Plan"), "");
    note(&s, Some("S"), "[[Plan B]] and [[Planning|x]]");
    assert!(backlink_ids(&s, target).is_empty());
}

#[test]
fn self_deleted_and_encrypted_sources_excluded() {
    let s = store();
    let target = note(&s, Some("Hub"), "I mention myself: [[Hub]]");
    let live = note(&s, Some("Live"), "[[Hub]]");
    let deleted = note(&s, Some("Gone"), "[[Hub]]");
    let encrypted = note(&s, Some("Locked"), "[[Hub]]");
    cmd(&s, "notes_delete", json!({ "id": deleted })).expect("delete");
    s.conn()
        .execute(
            "UPDATE notes SET is_encrypted = 1 WHERE id = ?1",
            [encrypted],
        )
        .expect("mark encrypted");
    assert_eq!(backlink_ids(&s, target), vec![live]);
}

#[test]
fn like_wildcards_and_backslash_in_title_are_literal() {
    let s = store();
    let target = note(&s, Some("50%_off"), "");
    let exact = note(&s, Some("Exact"), "Deal: [[50%_off]]");
    note(
        &s,
        Some("Over"),
        "Deal: [[50 percent Xoff]] and [[50%Xoff]]",
    );
    assert_eq!(backlink_ids(&s, target), vec![exact]);

    let bs = note(&s, Some("a\\b"), "");
    let bs_exact = note(&s, Some("BsExact"), "[[a\\b]]");
    note(&s, Some("BsOther"), "[[ab]]");
    assert_eq!(backlink_ids(&s, bs), vec![bs_exact]);
}

#[test]
fn empty_title_returns_empty_list() {
    let s = store();
    let blank = note(&s, Some("   "), "");
    note(&s, Some("S"), "[[]] and [[   ]]");
    assert!(backlink_ids(&s, blank).is_empty());
    let untitled = note(&s, None, "");
    assert!(backlink_ids(&s, untitled).is_empty());
}

#[test]
fn missing_or_deleted_target_is_404() {
    let s = store();
    let err = cmd(&s, "notes_backlinks", json!({ "id": 999_999 })).unwrap_err();
    assert_eq!(err.status, 404);
    let target = note(&s, Some("Doomed"), "");
    note(&s, Some("S"), "[[Doomed]]");
    cmd(&s, "notes_delete", json!({ "id": target })).expect("delete");
    let err = cmd(&s, "notes_backlinks", json!({ "id": target })).unwrap_err();
    assert_eq!(err.status, 404);
}

#[test]
fn ordered_by_updated_desc() {
    let s = store();
    let target = note(&s, Some("Topic"), "");
    let older = note(&s, Some("Older"), "[[Topic]]");
    let newer = note(&s, Some("Newer"), "[[Topic|t]]");
    {
        let conn = s.conn();
        conn.execute(
            "UPDATE notes SET updated_at = '2026-01-01 00:00:00' WHERE id = ?1",
            [older],
        )
        .expect("stamp older");
        conn.execute(
            "UPDATE notes SET updated_at = '2026-06-01 00:00:00' WHERE id = ?1",
            [newer],
        )
        .expect("stamp newer");
    }
    assert_eq!(backlink_ids(&s, target), vec![newer, older]);
}
