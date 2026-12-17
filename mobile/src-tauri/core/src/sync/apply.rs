//! Pull-apply: upsert desktop rows into the phone store, uuid-keyed, in
//! dependency order, with desktop-int → local-id FK resolution.
//!
//! The protocol's invariants (docs/design/sync-protocol.md §3 Changes):
//! * application is **idempotent by uuid** — kill-mid-pull re-pulls the same
//!   window safely;
//! * rows are applied **LWW by `updated_at`**: a row whose remote timestamp
//!   is not newer than the local one is skipped (the phone's unpushed edit
//!   wins until the drain settles it);
//! * integer ids never cross the wire as identity — they arrive as
//!   `remote_id` and every FK is re-resolved through the parent's
//!   `remote_id` mapping.

use rusqlite::Connection;
use serde_json::Value;

use crate::error::WireError;

/// One synced entity: the phone table, the columns copied straight from the
/// desktop row (same names on both sides), and the int-FK columns that must
/// be resolved through a parent table's `remote_id`.
struct EntitySpec {
    name: &'static str,
    table: &'static str,
    /// Columns copied verbatim from the desktop row dict (null → SQL NULL).
    columns: &'static [&'static str],
    /// (column, parent table): the desktop row's value for `column` is a
    /// desktop id; the local value is `SELECT id FROM parent WHERE
    /// remote_id = <that id>`. A self-FK resolves within the same table.
    fks: &'static [(&'static str, &'static str)],
    /// Junction tables upsert by their (parent, tag) pair instead of uuid.
    junction: bool,
}

const fn plain(
    name: &'static str,
    table: &'static str,
    columns: &'static [&'static str],
    fks: &'static [(&'static str, &'static str)],
) -> EntitySpec {
    EntitySpec {
        name,
        table,
        columns,
        fks,
        junction: false,
    }
}

const SPECS: &[EntitySpec] = &[
    plain(
        "tags",
        "tags",
        &[
            "name",
            "parent_id",
            "is_tracker",
            "created_at",
            "updated_at",
        ],
        &[("parent_id", "tags")],
    ),
    plain(
        "templates",
        "templates",
        &["name", "body", "is_builtin", "created_at", "updated_at"],
        &[],
    ),
    plain(
        "note_folders",
        "note_folders",
        &[
            "name",
            "parent_id",
            "color",
            "sort_order",
            "is_deleted",
            "deleted_at",
            "created_at",
            "updated_at",
        ],
        &[("parent_id", "note_folders")],
    ),
    plain(
        "entries",
        "entries",
        &[
            "entry_date",
            "title",
            "body",
            "summary",
            "mood",
            "is_deleted",
            "deleted_at",
            "is_encrypted",
            "encrypted_at",
            "encryption_salt",
            "latitude",
            "longitude",
            "location_name",
            "external_source",
            "external_id",
            "external_updated_at",
            "sync_hash",
            "template_id",
            "word_count",
            "created_at",
            "updated_at",
        ],
        &[("template_id", "templates")],
    ),
    plain(
        "notes",
        "notes",
        &[
            "folder_id",
            "parent_note_id",
            "title",
            "body",
            "is_pinned",
            "color",
            "is_encrypted",
            "encrypted_at",
            "encryption_salt",
            "sort_order",
            "is_deleted",
            "deleted_at",
            "created_at",
            "updated_at",
        ],
        &[("folder_id", "note_folders"), ("parent_note_id", "notes")],
    ),
    plain(
        "note_pages",
        "note_pages",
        &[
            "note_id",
            "title",
            "body",
            "sort_order",
            "color",
            "created_at",
            "updated_at",
        ],
        &[("note_id", "notes")],
    ),
    // entry_events/prompts/sentiments + media/voice/note_media depend on
    // entries/notes/media, which APPLY_ORDER guarantees arrive first.
    plain(
        "entry_events",
        "entry_events",
        &["entry_id", "kind", "content", "label", "updated_at"],
        &[("entry_id", "entries")],
    ),
    plain(
        "entry_prompts",
        "entry_prompts",
        &["entry_id", "prompt_text", "created_at", "updated_at"],
        &[("entry_id", "entries")],
    ),
    plain(
        "entry_sentiments",
        "entry_sentiments",
        &[
            "entry_id",
            "primary_emotion",
            "secondary_emotion",
            "intensity",
            "valence",
            "created_at",
            "updated_at",
        ],
        &[("entry_id", "entries")],
    ),
    plain(
        "media",
        "media",
        &[
            "entry_id",
            "filename",
            "media_type",
            "file_size",
            "storage_path",
            "caption",
            "is_inline",
            "thumb_state",
            "created_at",
            "updated_at",
        ],
        &[("entry_id", "entries")],
    ),
    plain(
        "voice_recordings",
        "voice_recordings",
        &[
            "entry_id",
            "media_id",
            "duration_seconds",
            "audio_format",
            "transcription",
            "is_transcribed",
            "created_at",
            "updated_at",
        ],
        &[("entry_id", "entries"), ("media_id", "media")],
    ),
    plain(
        "note_media",
        "note_media",
        &[
            "note_id",
            "filename",
            "media_type",
            "file_size",
            "storage_path",
            "caption",
            "created_at",
            "updated_at",
        ],
        &[("note_id", "notes")],
    ),
];

const ENTRY_TAGS: EntitySpec = EntitySpec {
    name: "entry_tags",
    table: "entry_tags",
    columns: &["tracking_value", "updated_at"],
    fks: &[("entry_id", "entries"), ("tag_id", "tags")],
    junction: true,
};

const NOTE_TAGS: EntitySpec = EntitySpec {
    name: "note_tags",
    table: "note_tags",
    columns: &["updated_at"],
    fks: &[("note_id", "notes"), ("tag_id", "tags")],
    junction: true,
};

fn spec_for(entity: &str) -> Option<&'static EntitySpec> {
    if entity == "entry_tags" {
        return Some(&ENTRY_TAGS);
    }
    if entity == "note_tags" {
        return Some(&NOTE_TAGS);
    }
    SPECS.iter().find(|s| s.name == entity)
}

/// Pull/bootstrap apply order: parents strictly before children, so an
/// FK-bearing row's parent is already mapped when the row applies.
pub const APPLY_ORDER: &[&str] = &[
    "tags",
    "templates",
    "note_folders",
    "entries",
    "notes",
    "note_pages",
    "entry_tags",
    "note_tags",
    "entry_events",
    "entry_prompts",
    "entry_sentiments",
    "media",
    "voice_recordings",
    "note_media",
];

#[derive(Default, Debug)]
pub struct ApplyStats {
    pub applied: u64,
    /// LWW-skipped: the local row is newer (an unpushed phone edit).
    pub skipped: u64,
    /// FK parent missing on this pass — retried once at the end of the run.
    pub pending: u64,
}

/// Normalize a timestamp text for LWW comparison: the desktop serializes
/// ORM datetimes as "YYYY-MM-DD HH:MM:SS.ffffff" but raw CURRENT_TIMESTAMP
/// rows and the phone store use "YYYY-MM-DD HH:MM:SS" (both UTC). A shared
/// shape makes the string comparison meaningful; "T" separators normalize
/// too, just in case.
fn norm_ts(ts: &str) -> String {
    ts.replace('T', " ")
}

/// Protect a row's queued local edits from a pull. Returns true to skip
/// the incoming row.
///
/// The row's own `updated_at` is the phone's local clock, so a desktop
/// stamp can beat it without the desktop having changed anything: the pull
/// that runs before every push brings back the phone's own last-pushed
/// version. If the incoming stamp is no newer than the base the pending
/// ops were built on, it is exactly that version, so the local edit is
/// newer: skip it, and the push carries the edit up. A genuinely newer
/// desktop version still applies, and the push then reports the conflict.
///
/// Behind a pending create the base is NULL (no desktop row known). The
/// desktop row exists now (the create applied but its answer was lost), and
/// the desktop treats a retried create as a base-less update. So the
/// create and every op behind it take the desktop row's `created_at` as
/// their base: the version the lost create made. The desktop sets
/// `created_at` and `updated_at` in the same insert, so an untouched row
/// applies cleanly and a desktop edit made in the meantime raises a
/// conflict (a resolvable marker) instead of being overwritten, whichever
/// side's clock runs ahead. A row without `created_at` gets the oldest
/// possible base, so it always conflicts: a marker, never a silent loss.
fn guard_pending_edits(
    conn: &Connection,
    table: &str,
    local_id: i64,
    remote_updated: &str,
    remote_created: Option<&str>,
) -> Result<bool, WireError> {
    let first: Option<Option<String>> = conn
        .query_row(
            "SELECT base_updated_at FROM sync_outbox \
             WHERE entity = ?1 AND local_id = ?2 ORDER BY id LIMIT 1",
            rusqlite::params![table, local_id],
            |r| r.get(0),
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })
        .map_err(WireError::from)?;
    match first {
        None => Ok(false),
        Some(Some(base)) => Ok(remote_updated <= norm_ts(&base).as_str()),
        Some(None) => {
            conn.execute(
                "UPDATE sync_outbox SET base_updated_at = ?1 WHERE entity = ?2 \
                 AND local_id = ?3 AND base_updated_at IS NULL",
                rusqlite::params![
                    remote_created.map_or_else(|| "0000-00-00 00:00:00".to_string(), norm_ts),
                    table,
                    local_id
                ],
            )
            .map_err(WireError::from)?;
            Ok(false)
        }
    }
}

/// json Value → a rusqlite-bindable value (bools → 0/1 ints).
fn sql_value(v: &Value) -> rusqlite::types::Value {
    use rusqlite::types::Value as SV;
    match v {
        Value::Null => SV::Null,
        Value::Bool(b) => SV::Integer(if *b { 1 } else { 0 }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                SV::Integer(i)
            } else {
                SV::Real(n.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(s) => SV::Text(s.clone()),
        other => SV::Text(other.to_string()),
    }
}

/// Resolve a desktop int FK to the local parent id; `None` = parent not yet
/// present (the caller defers or nulls the FK).
fn resolve_fk(conn: &Connection, parent_table: &str, desktop_id: i64) -> Option<i64> {
    conn.query_row(
        &format!("SELECT id FROM {parent_table} WHERE remote_id = ?1"),
        [desktop_id],
        |r| r.get(0),
    )
    .ok()
}

/// Apply one entity's page of desktop rows inside the caller's transaction.
/// Returns the keyset boundary of the LAST seen row — "ts|key[,key…]" — so
/// the caller can advance the entity's cursor even when every row was
/// LWW-skipped.
///
/// `null_missing_fk`: the first pass defers rows whose FK parent has not
/// arrived yet (they come back after the other entities of this run); the
/// end-of-run retry passes `true` and such rows apply with the FK nulled —
/// the tree shape heals when the parent's next change re-pulls it.
pub fn apply_items(
    conn: &Connection,
    entity: &str,
    items: &[Value],
    null_missing_fk: bool,
) -> Result<(ApplyStats, Option<String>, Vec<Value>), WireError> {
    let spec = spec_for(entity)
        .ok_or_else(|| WireError::validation(format!("unknown entity: {entity}")))?;
    let mut stats = ApplyStats::default();
    // Pages arrive in ascending (updated_at, key) order, so the LAST row is
    // the keyset boundary — recorded even for LWW-skipped rows.
    let mut boundary: Option<String> = None;
    // FK-pending rows return to the caller: parents may land in a LATER
    // entity of the same run, so the engine retries them once at the end
    // (`retry_pending`) instead of dropping them forever.
    let mut pending: Vec<Value> = Vec::new();

    for row in items {
        let ts = row.get("updated_at").and_then(Value::as_str).unwrap_or("");
        boundary = Some(boundary_text(spec, row, ts));
        match apply_row(conn, spec, row, null_missing_fk) {
            Ok(RowOutcome::Applied) => stats.applied += 1,
            Ok(RowOutcome::SkippedLww) => stats.skipped += 1,
            Ok(RowOutcome::PendingFk) => {
                stats.pending += 1;
                pending.push(row.clone());
            }
            Err(e) => return Err(e),
        }
    }
    Ok((stats, boundary, pending))
}

/// The end-of-run retry: re-apply rows deferred for missing FK parents,
/// nulling still-missing FKs (the tree shape heals when the parent's next
/// change re-pulls it).
pub fn retry_pending(
    conn: &Connection,
    entity: &str,
    pending: &[Value],
) -> Result<ApplyStats, WireError> {
    let spec = spec_for(entity)
        .ok_or_else(|| WireError::validation(format!("unknown entity: {entity}")))?;
    let mut stats = ApplyStats::default();
    for row in pending {
        match apply_row(conn, spec, row, true)? {
            RowOutcome::Applied => stats.applied += 1,
            _ => stats.skipped += 1,
        }
    }
    Ok(stats)
}

fn boundary_text(spec: &EntitySpec, row: &Value, ts: &str) -> String {
    if spec.junction {
        let a = row.get(first_fk(spec)).and_then(Value::as_i64).unwrap_or(0);
        let b = row
            .get(second_fk(spec))
            .and_then(Value::as_i64)
            .unwrap_or(0);
        format!("{ts}|{a},{b}")
    } else {
        let id = row.get("id").and_then(Value::as_i64).unwrap_or(0);
        format!("{ts}|{id}")
    }
}

fn first_fk(spec: &EntitySpec) -> &str {
    spec.fks.first().map(|(c, _)| *c).unwrap_or("entry_id")
}

fn second_fk(spec: &EntitySpec) -> &str {
    spec.fks.get(1).map(|(c, _)| *c).unwrap_or("tag_id")
}

enum RowOutcome {
    Applied,
    SkippedLww,
    PendingFk,
}

fn apply_row(
    conn: &Connection,
    spec: &EntitySpec,
    row: &Value,
    null_missing_fk: bool,
) -> Result<RowOutcome, WireError> {
    let uuid = row
        .get("uuid")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::internal("sync row without a uuid"))?;
    let remote_updated = norm_ts(row.get("updated_at").and_then(Value::as_str).unwrap_or(""));

    // FK resolution (desktop int → local id): defer on a missing parent,
    // or null the FK on the retry pass.
    let mut fk_values: Vec<(&'static str, Option<i64>)> = Vec::new();
    for (col, parent) in spec.fks {
        let desktop_id = row.get(*col).and_then(Value::as_i64);
        let local = match desktop_id {
            None => None,
            Some(d) => match resolve_fk(conn, parent, d) {
                Some(l) => Some(l),
                None if null_missing_fk => None,
                None => return Ok(RowOutcome::PendingFk),
            },
        };
        fk_values.push((col, local));
    }
    if spec.junction {
        return apply_junction(conn, spec, row, &fk_values, &remote_updated);
    }

    // Same-NAME tag collision (name is UNIQUE on both sides): a tag created
    // on the phone and the same tag pulled from the desktop must merge into
    // ONE row — adopt the desktop's uuid + remote_id onto the local row so
    // the insert below cannot hit the UNIQUE(name) constraint.
    if spec.name == "tags" {
        if let Some(name) = row.get("name").and_then(Value::as_str) {
            let by_name: Option<i64> = conn
                .query_row(
                    "SELECT id FROM tags WHERE name = ?1 AND uuid != ?2",
                    rusqlite::params![name, uuid],
                    |r| r.get(0),
                )
                .ok();
            if let Some(local_id) = by_name {
                let rid = row.get("id").and_then(Value::as_i64);
                conn.execute(
                    "UPDATE tags SET uuid = ?1, remote_id = ?2 WHERE id = ?3",
                    rusqlite::params![uuid, rid, local_id],
                )
                .map_err(WireError::from)?;
            }
        }
    }

    // Existing row by uuid → LWW gate.
    let existing: Option<(i64, String, Option<i64>)> = conn
        .query_row(
            &format!(
                "SELECT id, updated_at, remote_id FROM {} WHERE uuid = ?1",
                spec.table
            ),
            [uuid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })
        .map_err(WireError::from)?;
    if let Some((local_id, local_updated, remote_id)) = &existing {
        if remote_id.is_none() {
            // First sight of the desktop id for a phone-created row: adopt it.
            let rid = row.get("id").and_then(Value::as_i64);
            if let Some(rid) = rid {
                conn.execute(
                    &format!("UPDATE {} SET remote_id = ?1 WHERE id = ?2", spec.table),
                    rusqlite::params![rid, local_id],
                )
                .map_err(WireError::from)?;
            }
        }
        if matches!(spec.table, "entries" | "notes")
            && guard_pending_edits(
                conn,
                spec.table,
                *local_id,
                &remote_updated,
                row.get("created_at").and_then(Value::as_str),
            )?
        {
            return Ok(RowOutcome::SkippedLww);
        }
        if remote_updated <= norm_ts(local_updated) {
            return Ok(RowOutcome::SkippedLww);
        }
    }

    // Column list: straight copies + resolved FKs (FK overrides its column).
    let mut cols: Vec<String> = Vec::new();
    let mut vals: Vec<rusqlite::types::Value> = Vec::new();
    for c in spec.columns {
        let is_fk = spec.fks.iter().any(|(fk_col, _)| *fk_col == *c);
        if is_fk {
            continue; // FK columns are bound from the resolved values
        }
        if let Some(v) = row.get(*c) {
            cols.push((*c).to_string());
            vals.push(sql_value(v));
        }
    }
    for (col, local) in &fk_values {
        cols.push((*col).to_string());
        vals.push(match local {
            Some(l) => rusqlite::types::Value::Integer(*l),
            None => rusqlite::types::Value::Null,
        });
    }

    match existing {
        Some((local_id, _, _)) => {
            let sets: Vec<String> = cols.iter().map(|c| format!("{c} = ?")).collect();
            vals.push(rusqlite::types::Value::Integer(local_id));
            conn.execute(
                &format!("UPDATE {} SET {} WHERE id = ?", spec.table, sets.join(", ")),
                rusqlite::params_from_iter(vals),
            )
            .map_err(WireError::from)?;
        }
        None => {
            let rid = row.get("id").and_then(Value::as_i64);
            cols.push("uuid".into());
            vals.push(rusqlite::types::Value::Text(uuid.to_string()));
            cols.push("remote_id".into());
            vals.push(match rid {
                Some(r) => rusqlite::types::Value::Integer(r),
                None => rusqlite::types::Value::Null,
            });
            let placeholders: Vec<&str> = cols.iter().map(|_| "?").collect();
            conn.execute(
                &format!(
                    "INSERT INTO {} ({}) VALUES ({})",
                    spec.table,
                    cols.join(", "),
                    placeholders.join(", ")
                ),
                rusqlite::params_from_iter(vals),
            )
            .map_err(WireError::from)?;
        }
    }
    Ok(RowOutcome::Applied)
}

fn apply_junction(
    conn: &Connection,
    spec: &EntitySpec,
    row: &Value,
    fk_values: &[(&'static str, Option<i64>)],
    remote_updated: &str,
) -> Result<RowOutcome, WireError> {
    let uuid = row
        .get("uuid")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::internal("junction row without a uuid"))?;
    let parent_col = first_fk(spec);
    let tag_col = second_fk(spec);
    let (Some(parent_local), Some(tag_local)) = (
        fk_values.first().and_then(|(_, v)| *v),
        fk_values.get(1).and_then(|(_, v)| *v),
    ) else {
        return Ok(RowOutcome::PendingFk);
    };

    let existing: Option<(String,)> = conn
        .query_row(
            &format!(
                "SELECT updated_at FROM {} WHERE {parent_col} = ?1 AND {tag_col} = ?2",
                spec.table
            ),
            rusqlite::params![parent_local, tag_local],
            |r| Ok((r.get(0)?,)),
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })
        .map_err(WireError::from)?;
    if let Some((local_updated,)) = &existing {
        if remote_updated <= &norm_ts(local_updated) {
            // Adopt the junction's uuid so tombstones can find this row.
            conn.execute(
                &format!(
                    "UPDATE {} SET uuid = ?1 WHERE {parent_col} = ?2 AND {tag_col} = ?3",
                    spec.table
                ),
                rusqlite::params![uuid, parent_local, tag_local],
            )
            .map_err(WireError::from)?;
            return Ok(RowOutcome::SkippedLww);
        }
    }

    // Only entry_tags carries a tracker reading; note_tags has no such column.
    if spec.columns.contains(&"tracking_value") {
        let tracking: Option<String> = match row.get("tracking_value") {
            Some(Value::String(s)) => Some(s.clone()),
            _ => None,
        };
        conn.execute(
            &format!(
                "INSERT INTO {table} ({parent_col}, {tag_col}, tracking_value, uuid, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5) \
                 ON CONFLICT({parent_col}, {tag_col}) DO UPDATE SET \
                 tracking_value = excluded.tracking_value, uuid = excluded.uuid, \
                 updated_at = excluded.updated_at",
                table = spec.table,
            ),
            rusqlite::params![parent_local, tag_local, tracking, uuid, remote_updated],
        )
    } else {
        conn.execute(
            &format!(
                "INSERT INTO {table} ({parent_col}, {tag_col}, uuid, updated_at) \
                 VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT({parent_col}, {tag_col}) DO UPDATE SET \
                 uuid = excluded.uuid, updated_at = excluded.updated_at",
                table = spec.table,
            ),
            rusqlite::params![parent_local, tag_local, uuid, remote_updated],
        )
    }
    .map_err(WireError::from)?;
    Ok(RowOutcome::Applied)
}

/// Apply one tombstone: delete the local row by uuid. Soft-delete entities
/// (entries/notes/folders) are hard-deleted here — the desktop
/// only tombstones them on purge — and FK cascades clean their children.
pub fn apply_tombstones(conn: &Connection, tombstones: &[Value]) -> Result<u64, WireError> {
    let mut n = 0;
    for t in tombstones {
        let Some(entity) = t.get("entity").and_then(Value::as_str) else {
            continue;
        };
        let Some(uuid) = t.get("uuid").and_then(Value::as_str) else {
            continue;
        };
        let Some(spec) = spec_for(entity) else {
            continue;
        };
        // Side effects the desktop's own delete/purge paths run — mirrored
        // so the phone's store stays consistent after a purge.
        if spec.name == "media" || spec.name == "note_media" {
            // Unlink the local file (pulled, or a phone capture) + its
            // bookkeeping row.
            let local: Option<String> = conn
                .query_row(
                    "SELECT local_path FROM media_files WHERE uuid = ?1",
                    [uuid],
                    |r| r.get(0),
                )
                .ok();
            if let Some(path) = local {
                let _ = std::fs::remove_file(&path);
            }
            conn.execute("DELETE FROM media_files WHERE uuid = ?1", [uuid])
                .map_err(WireError::from)?;
        }
        let changed = conn
            .execute(
                &format!("DELETE FROM {} WHERE uuid = ?1", spec.table),
                [uuid],
            )
            .map_err(WireError::from)?;
        n += changed as u64;
    }
    Ok(n)
}

/// Entity → the parent entities its rows FK into (from the fks registry) —
/// used by the pull to skip dependents of an entity skipped this run, so
/// children don't apply against a missing parent with nulled FKs.
const DEPENDENTS: &[(&str, &[&str])] = &[
    (
        "entries",
        &[
            "entry_tags",
            "media",
            "voice_recordings",
            "entry_events",
            "entry_prompts",
            "entry_sentiments",
        ],
    ),
    ("notes", &["note_pages", "note_tags", "note_media"]),
    ("tags", &["entry_tags", "note_tags"]),
    ("note_folders", &["notes"]),
    ("templates", &["entries"]),
    ("media", &["voice_recordings"]),
];

/// True when `entity` FKs into any entity skipped this run.
pub fn depends_on_skipped(entity: &str, skipped: &[&'static str]) -> bool {
    DEPENDENTS
        .iter()
        .filter(|(parent, _)| skipped.contains(parent))
        .any(|(_, deps)| deps.contains(&entity))
}
