"""Sync-service engine tests — the desktop half's protocol contracts that
the phone-side Phase E engine depends on (PR #34 review round):

* ``pair_init``: a LAN caller receives the ACTIVE loopback-opened window
  (the one whose code the desktop displays), never a fresh invisible one —
  manual pairing works again while the window binding stays intact.
* ``changes``: the ``tombstone_cursor`` high-water mark pages deletions
  independently of the entity cursor (a purge mid-pull can no longer
  strand tombstones behind every advanced cursor).
* ``push``: conflict detection compares against the PRE-BATCH
  ``updated_at`` (two field-group ops for one row must not conflict with
  each other), a pushed note body re-derives hashtag associations, and a
  pushed trash flag re-parents the note's children.
* ``bootstrap_entity``: junction tables (no ``id`` column) paginate by
  their composite key.
"""

from __future__ import annotations

from sqlalchemy import select

from app.models.note import Note, NoteTag
from app.models.tag import Tag
from app.models.sync import SyncTombstone
from app.services import sync_service
from app.services.hashtag import extract_hashtags


async def test_media_manifest_pages_by_id(db_session):
    """A first sync must page the media manifest, not build one huge list."""
    from datetime import date

    from app.models.entry import Entry
    from app.models.media import Media

    from app.core.config import settings

    entry = Entry(entry_date=date(2026, 1, 1), body="x")
    db_session.add(entry)
    await db_session.flush()
    # Only files on disk are offered (a missing one would 404 forever).
    (settings.MEDIA_DIR / "images").mkdir(parents=True, exist_ok=True)
    for i in range(3):
        (settings.MEDIA_DIR / f"images/{i}.png").write_bytes(b"x")
        db_session.add(
            Media(
                entry_id=entry.id,
                filename=f"{i}.png",
                media_type="image",
                file_size=1,
                storage_path=f"images/{i}.png",
            )
        )
    await db_session.commit()

    first = await sync_service.media_manifest(db_session, limit=2)
    assert [i["storage_path"] for i in first["items"]] == ["images/0.png", "images/1.png"]
    assert first["next_after_id"] == first["items"][-1]["id"]

    second = await sync_service.media_manifest(db_session, after_id=first["next_after_id"], limit=2)
    assert [i["storage_path"] for i in second["items"]] == ["images/2.png"]
    assert second["next_after_id"] is None

    # A skipped row at a page boundary must not stall or skip paging: the
    # cursor follows the rows read, not the items offered.
    (settings.MEDIA_DIR / "images/1.png").unlink()
    first = await sync_service.media_manifest(db_session, limit=2)
    assert [i["storage_path"] for i in first["items"]] == ["images/0.png"]
    second = await sync_service.media_manifest(db_session, after_id=first["next_after_id"], limit=2)
    assert [i["storage_path"] for i in second["items"]] == ["images/2.png"]


async def test_pair_init_reuses_active_loopback_window_for_lan(db_session):
    # Module-global pairing state leaks across tests (windows live 300 s) —
    # reset so the LAN reuse finds THIS test's window, not a prior one's.
    sync_service._pairing_state.clear()
    sync_service._pairing_attempts.clear()
    # The desktop UI opens a window (loopback: it receives the code).
    loop = await sync_service.pair_init(db_session, "desk", loopback=True)
    assert loop["code"]

    # A LAN caller pairing manually gets THE SAME window — not a fresh one
    # whose code nobody can see (the phone confirms the displayed code).
    lan = await sync_service.pair_init(db_session, "pixel", loopback=False)
    assert lan["pairing_id"] == loop["pairing_id"]
    assert lan["salt"] == loop["salt"]
    assert "code" not in lan  # the code never crosses to LAN callers

    # The LAN window confirms with the DESKTOP's displayed code.
    from app.services.sync_service import derive_pairing_secret, proof_of

    secret = derive_pairing_secret(loop["code"], loop["salt"])
    proof = proof_of(secret, f"{loop['pairing_id']}:pixel")
    confirmed = await sync_service.pair_confirm(db_session, loop["pairing_id"], loop["code"], proof)
    assert confirmed["device_id"] > 0


async def test_changes_tombstone_cursor_filters_delivered_tombstones(db_session):
    # Two tombstones written at increasing timestamps.
    from datetime import datetime

    t_old = "2026-12-01 10:00:00"
    t_new = "2026-12-02 10:00:00"
    db_session.add_all(
        [
            SyncTombstone(
                entity="media", uuid="old-uuid", deleted_at=datetime.fromisoformat(t_old)
            ),
            SyncTombstone(
                entity="media", uuid="new-uuid", deleted_at=datetime.fromisoformat(t_new)
            ),
        ]
    )
    await db_session.commit()

    # Entity cursor at zero: both tombstones ride any entity's page.
    page = await sync_service.changes(db_session, "", "entries")
    delivered = {t["uuid"] for t in page["tombstones"]}
    assert delivered == {"old-uuid", "new-uuid"}
    assert page["tombstone_cursor"] == t_new

    # The phone's high-water mark suppresses already-processed tombstones.
    page = await sync_service.changes(db_session, "", "entries", tombstone_cursor=t_old)
    delivered = {t["uuid"] for t in page["tombstones"]}
    assert delivered == {"new-uuid"}

    # Fully caught up: nothing left.
    page = await sync_service.changes(db_session, "", "entries", t_new)
    assert page["tombstones"] == []


async def test_push_multi_group_ops_do_not_conflict_with_each_other(db_session):
    entry = await _note_entry_fixture(db_session)
    base = str(entry.updated_at)

    # One phone edit touching content AND meta: two ops, one base. The
    # first apply bumps updated_at; the second must NOT conflict against
    # the phone's own first op.
    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "entries",
                "op": "update",
                "uuid": entry.uuid,
                "field_group": "content",
                "base_updated_at": base,
                "data": {"body": "new body"},
            },
            {
                "entity": "entries",
                "op": "update",
                "uuid": entry.uuid,
                "field_group": "meta",
                "base_updated_at": base,
                "data": {"title": "new title"},
            },
        ],
    )
    assert [r["status"] for r in results] == ["applied", "applied"]
    await db_session.refresh(entry)
    assert entry.body == "new body"
    assert entry.title == "new title"


async def test_push_conflicts_when_desktop_edited_since_base(db_session):
    entry = await _note_entry_fixture(db_session)
    # The desktop edited after the phone's base.
    entry.updated_at = _later_dt(entry.updated_at)
    await db_session.commit()

    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "entries",
                "op": "update",
                "uuid": entry.uuid,
                "field_group": "content",
                "base_updated_at": "2026-12-01 00:00:00",  # older than the edit
                "data": {"body": "phone version"},
            }
        ],
    )
    assert results[0]["status"] == "conflict"


def _stale_edit(uuid_, edited_at, group="content", data=None):
    return {
        "entity": "entries",
        "op": "update",
        "uuid": uuid_,
        "field_group": group,
        "base_updated_at": "2000-01-01 00:00:00",  # the desktop edited since
        "edited_at": edited_at,
        "data": data or {"body": "phone version"},
    }


async def test_push_newer_phone_edit_wins_a_conflict(db_session):
    """Both sides edited since the phone's base: the most recent edit wins.
    The phone's edit is newer, so it is applied and flagged ``merged`` (the
    phone re-pulls the row to pick up the desktop's other groups)."""
    entry = await _note_entry_fixture(db_session)
    entry.title = "desktop title"
    await db_session.commit()
    await db_session.refresh(entry)
    newer = _later_dt(entry.updated_at).isoformat(sep=" ")

    results = await sync_service.push(db_session, [_stale_edit(entry.uuid, newer)])
    assert results[0]["status"] == "applied"
    assert results[0]["merged"] is True
    await db_session.refresh(entry)
    assert entry.body == "phone version"
    assert entry.title == "desktop title", "the desktop's other group survives"


async def test_push_older_phone_edit_is_superseded(db_session):
    """The desktop's edit is newer (or the same second): the desktop keeps
    its version, the op answers ``superseded`` and the row is re-stamped so
    the phone's next pull takes the desktop's version back."""
    entry = await _note_entry_fixture(db_session)
    entry.body = "desktop body"
    await db_session.commit()
    await db_session.refresh(entry)
    before = entry.updated_at

    tie = entry.sync_content_at.isoformat(sep=" ")  # same second as the desktop edit
    for edited_at in ("2026-01-01 00:00:00", tie):
        results = await sync_service.push(db_session, [_stale_edit(entry.uuid, edited_at)])
        assert results[0]["status"] == "superseded", edited_at
        await db_session.refresh(entry)
        assert entry.body == "desktop body"
        assert entry.updated_at >= before


async def test_push_recency_is_per_field_group(db_session):
    """Two ops for one row in one batch: each group is judged by its own
    edit time against the desktop's pre-batch stamp."""
    entry = await _note_entry_fixture(db_session)
    entry.body = "desktop body"
    await db_session.commit()
    await db_session.refresh(entry)
    older = "2026-01-01 00:00:00"
    newer = _later_dt(entry.updated_at).isoformat(sep=" ")

    results = await sync_service.push(
        db_session,
        [
            _stale_edit(entry.uuid, older),
            _stale_edit(entry.uuid, newer, "meta", {"title": "phone title"}),
        ],
    )
    assert [r["status"] for r in results] == ["superseded", "applied"]
    await db_session.refresh(entry)
    assert entry.body == "desktop body"
    assert entry.title == "phone title"


async def test_push_keeps_an_older_phone_edit_to_another_group(db_session):
    """The desktop changed only the title after the phone's base; the
    phone's (older) body edit touches a different group, so it still
    applies — recency only decides between edits to the same group."""
    entry = await _note_entry_fixture(db_session)
    await db_session.refresh(entry)
    base = entry.updated_at.isoformat(sep=" ")
    later = _later_dt(entry.updated_at)
    entry.title = "desktop title"
    await db_session.flush()
    # Pin the stamps a second later than the base (same-second test clock).
    entry.updated_at = later
    entry.sync_meta_at = later
    await db_session.commit()

    op = {**_stale_edit(entry.uuid, "2026-01-01 00:00:00"), "base_updated_at": base}
    results = await sync_service.push(db_session, [op])
    assert results[0]["status"] == "applied"
    assert results[0]["merged"] is True
    await db_session.refresh(entry)
    assert entry.body == "phone version"
    assert entry.title == "desktop title"


async def test_push_restamps_past_the_previous_stamp(db_session):
    """A superseded or merged row is re-stamped past its previous stamp, even
    when that stamp is in the future, so the phone's next pull re-serves it."""
    from datetime import datetime

    entry = await _note_entry_fixture(db_session)
    entry.body = "desktop body"
    await db_session.flush()
    future = datetime(2099, 1, 1)
    entry.updated_at = future
    entry.sync_content_at = future
    await db_session.commit()

    results = await sync_service.push(db_session, [_stale_edit(entry.uuid, "2026-01-01 00:00:00")])
    assert results[0]["status"] == "superseded"
    await db_session.refresh(entry)
    assert entry.updated_at > future


async def test_desktop_edits_stamp_only_their_field_group(db_session):
    entry = await _note_entry_fixture(db_session)
    await db_session.refresh(entry)
    stamp = entry.sync_content_at
    assert stamp is not None, "new rows get stamps"
    entry.sync_content_at = entry.sync_meta_at = stamp.replace(year=2000)
    await db_session.commit()

    entry.title = "renamed"
    await db_session.commit()
    await db_session.refresh(entry)
    assert entry.sync_meta_at.year != 2000, "the title change stamped meta"
    assert entry.sync_content_at.year == 2000, "content untouched"


async def test_push_applied_returns_desktop_stamp_for_the_next_base(db_session):
    """An applied op echoes the row's NEW desktop ``updated_at``; the phone
    adopts it as the base of its next edit, which must then apply — not come
    back as a false conflict against the phone's own previous push (found by
    the live phone↔desktop e2e: create on the phone, sync, edit again)."""
    from app.models.entry import Entry

    created = await sync_service.push(
        db_session,
        [
            {
                "entity": "entries",
                "op": "create",
                "uuid": "entry-stamp-uuid",
                "field_group": None,
                "base_updated_at": None,
                "data": {"entry_date": "2026-12-11", "title": "phone", "body": "b"},
            }
        ],
    )
    assert created[0]["status"] == "applied"
    stamp = created[0]["updated_at"]
    row = (
        await db_session.execute(select(Entry).where(Entry.uuid == "entry-stamp-uuid"))
    ).scalar_one()
    assert stamp == str(row.updated_at), "the echoed stamp is the stored one"

    # The phone's own clock (its local create time) is older than the
    # desktop's stamp — that stale base is exactly what used to conflict.
    stale = "2000-01-01 00:00:00"
    edit = {
        "entity": "entries",
        "op": "update",
        "uuid": "entry-stamp-uuid",
        "field_group": "meta",
        "data": {"title": "phone moved", "entry_date": "2026-12-12"},
    }
    assert (await sync_service.push(db_session, [{**edit, "base_updated_at": stale}]))[0][
        "status"
    ] == "conflict"

    updated = await sync_service.push(db_session, [{**edit, "base_updated_at": stamp}])
    assert updated[0]["status"] == "applied"
    await db_session.refresh(row)
    assert updated[0]["updated_at"] == str(row.updated_at), "updates echo their stored stamp"
    assert row.title == "phone moved"
    assert str(row.entry_date) == "2026-12-12"


async def test_push_note_body_rederives_hashtags(db_session):
    tag = Tag(name="sync", uuid="tag-sync-uuid")
    db_session.add(tag)
    note = Note(title="N", body="before", uuid="note-hashtag-uuid")
    db_session.add(note)
    await db_session.commit()

    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "notes",
                "op": "update",
                "uuid": note.uuid,
                "field_group": "content",
                "base_updated_at": str(_later_dt(note.updated_at)),  # newer: no conflict
                "data": {"body": "now with #sync"},
            }
        ],
    )
    assert results[0]["status"] == "applied"
    names = extract_hashtags("now with #sync")
    assert names == ["sync"]
    rows = (
        (await db_session.execute(select(NoteTag).where(NoteTag.note_id == note.id)))
        .scalars()
        .all()
    )
    assert len(rows) == 1
    assert (await db_session.get(Tag, rows[0].tag_id)).name == "sync"


async def test_push_note_delete_reparents_children(db_session):
    parent = Note(title="parent", body="p", uuid="note-parent-uuid")
    db_session.add(parent)
    await db_session.flush()
    child = Note(title="child", body="c", uuid="note-child-uuid", parent_note_id=parent.id)
    db_session.add(child)
    await db_session.commit()

    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "notes",
                "op": "update",
                "uuid": parent.uuid,
                "field_group": "flags",
                "base_updated_at": str(_later_dt(parent.updated_at)),  # newer: no conflict
                "data": {"is_deleted": True},
            }
        ],
    )
    assert results[0]["status"] == "applied"
    await db_session.refresh(child)
    assert child.parent_note_id is None, "the child was promoted, not orphaned"


async def test_bootstrap_entity_pages_junctions_by_composite_key(db_session):
    entry = await _note_entry_fixture(db_session)
    t1 = Tag(name="a", uuid="tag-a-uuid")
    t2 = Tag(name="b", uuid="tag-b-uuid")
    db_session.add_all([t1, t2])
    await db_session.flush()
    from app.models.tag import EntryTag

    db_session.add_all(
        [
            EntryTag(entry_id=entry.id, tag_id=t1.id, uuid="jt-1"),
            EntryTag(entry_id=entry.id, tag_id=t2.id, uuid="jt-2"),
        ]
    )
    await db_session.commit()

    # entry_tags has no id column: the composite (entry_id, tag_id) key
    # drives pagination and next_after_id is a "a,b" pair.
    page = await sync_service.bootstrap_entity(db_session, "entry_tags", 0, 200)
    assert len(page["items"]) == 2
    assert "," in str(page["next_after_id"])

    # Resuming strictly after the first row returns the second.
    first_key = f"{page['items'][0]['entry_id']},{page['items'][0]['tag_id']}"
    page2 = await sync_service.bootstrap_entity(db_session, "entry_tags", 0, 1, after_id=first_key)
    assert len(page2["items"]) == 1
    assert page2["items"][0]["uuid"] != page["items"][0]["uuid"]


async def _note_entry_fixture(db_session):
    from app.models.entry import Entry

    from datetime import date

    entry = Entry(
        uuid="entry-push-uuid",
        entry_date=date(2026, 12, 1),
        title="old title",
        body="old body",
    )
    db_session.add(entry)
    await db_session.commit()
    return entry


def _later_dt(current):
    """A datetime strictly after `current`."""
    from datetime import timedelta

    return current + timedelta(seconds=1)


async def test_phone_cannot_lock_or_unlock_a_note_with_pages(db_session):
    """An older phone locks/unlocks by pushing the body and the is_encrypted
    flag, but can't push pages. For a note with pages both halves answer
    "conflict" (desktop wins, row re-stamped for the next pull), so the
    desktop never ends up locked with plaintext pages or unlocked with
    ciphertext ones. Notes without pages still lock from the phone."""
    import base64
    from datetime import datetime

    from app.models.note import NotePage

    token = base64.b64encode(b"n" * 12 + b"c" * 40).decode()  # ciphertext-shaped
    old = datetime(2000, 1, 1)
    paged = Note(title="paged", body="plain", uuid="paged-uuid", updated_at=old)
    bare = Note(title="bare", body="plain", uuid="bare-uuid", updated_at=old)
    db_session.add_all([paged, bare])
    await db_session.flush()
    db_session.add(NotePage(note_id=paged.id, title="t", body="page", sort_order=0))
    await db_session.commit()

    def lock_ops(uuid: str) -> list[dict]:
        base = "2026-12-30 00:00:00"  # newer than the desktop: no plain conflict
        return [
            {
                "entity": "notes",
                "op": "update",
                "uuid": uuid,
                "field_group": "content",
                "base_updated_at": base,
                "data": {"body": token},
            },
            {
                "entity": "notes",
                "op": "update",
                "uuid": uuid,
                "field_group": "flags",
                "base_updated_at": base,
                "data": {"is_encrypted": True},
            },
        ]

    results = await sync_service.push(db_session, lock_ops("paged-uuid"))
    await db_session.commit()
    assert [r["status"] for r in results] == ["conflict", "conflict"]
    await db_session.refresh(paged)
    assert paged.body == "plain" and not paged.is_encrypted
    assert paged.updated_at > old, "re-stamped so the phone pulls it back"

    results = await sync_service.push(db_session, lock_ops("bare-uuid"))
    await db_session.commit()
    assert [r["status"] for r in results] == ["applied", "applied"]
    await db_session.refresh(bare)
    assert bare.body == token and bare.is_encrypted


async def test_boot_migration_adds_and_backfills_group_stamps(db_session):
    """A database from before the stamps gains the columns at boot, and
    every existing row's stamps start at its updated_at."""
    from sqlalchemy import text

    from app.core.database import _migrate_schema

    engine = db_session.bind
    async with engine.begin() as conn:
        for table in ("entries", "notes"):
            for group in ("content", "meta", "flags"):
                await conn.execute(text(f"ALTER TABLE {table} DROP COLUMN sync_{group}_at"))
        await conn.execute(
            text(
                "INSERT INTO entries (uuid, entry_date, title, body, is_deleted, "
                "is_encrypted, created_at, updated_at) VALUES ('legacy-stamp', "
                "'2026-12-01', 't', 'b', 0, 0, '2026-12-02 03:04:05', '2026-12-02 03:04:05')"
            )
        )
        await _migrate_schema(conn)
        row = (
            await conn.execute(
                text(
                    "SELECT sync_content_at, sync_meta_at, sync_flags_at FROM entries "
                    "WHERE uuid = 'legacy-stamp'"
                )
            )
        ).one()
        cols = {r[1] for r in (await conn.execute(text("PRAGMA table_info(notes)"))).all()}
    assert set(row) == {"2026-12-02 03:04:05"}
    assert {"sync_content_at", "sync_meta_at", "sync_flags_at"} <= cols


async def test_phone_lock_is_decided_as_one(db_session):
    """A phone lock arrives as a ciphertext body + the is_encrypted flag. The
    desktop edited the body after the phone's lock: both halves lose
    together, so the desktop never holds plaintext marked encrypted."""
    import base64

    entry = await _note_entry_fixture(db_session)
    await db_session.refresh(entry)
    base = entry.updated_at.isoformat(sep=" ")
    later = _later_dt(_later_dt(entry.updated_at))
    entry.body = "desktop plaintext"
    await db_session.flush()
    entry.updated_at = entry.sync_content_at = later
    await db_session.commit()

    token = base64.b64encode(b"n" * 12 + b"c" * 40).decode()  # ciphertext-shaped
    locked_at = "2026-01-01 00:00:00"  # before the desktop's edit
    ops = [
        {**_stale_edit(entry.uuid, locked_at, "content", {"body": token}), "base_updated_at": base},
        {
            **_stale_edit(entry.uuid, locked_at, "flags", {"is_encrypted": True}),
            "base_updated_at": base,
        },
    ]
    results = await sync_service.push(db_session, ops)
    assert [r["status"] for r in results] == ["superseded", "superseded"]
    await db_session.refresh(entry)
    assert entry.body == "desktop plaintext"
    assert not entry.is_encrypted


async def test_phone_lock_halves_cannot_split_across_seconds_or_batches(db_session):
    """The lock's two ops can carry different edit times (a second boundary)
    and arrive in different batches. The flag follows the body's outcome, so
    a superseded body never leaves the row marked encrypted, and an applied
    body is always followed by its flag."""
    import base64
    from datetime import datetime

    token = base64.b64encode(b"n" * 12 + b"c" * 40).decode()  # ciphertext-shaped

    async def scenario(uuid_, desktop_edit_at, body_at, flag_at):
        from app.models.entry import Entry
        from datetime import date

        base_dt = datetime(2026, 1, 1)
        entry = Entry(uuid=uuid_, entry_date=date(2026, 1, 1), title="t", body="plain")
        db_session.add(entry)
        await db_session.flush()
        entry.updated_at = entry.sync_content_at = entry.sync_flags_at = base_dt
        await db_session.commit()
        entry.body = "desktop plaintext"
        await db_session.flush()
        entry.updated_at = entry.sync_content_at = desktop_edit_at
        await db_session.commit()
        base = "2026-01-01 00:00:00"
        body_op = {
            **_stale_edit(uuid_, body_at, "content", {"body": token}),
            "base_updated_at": base,
        }
        flag_op = {
            **_stale_edit(uuid_, flag_at, "flags", {"is_encrypted": True}),
            "base_updated_at": base,
        }
        # Separate pushes: the halves land in different batches.
        r1 = await sync_service.push(db_session, [body_op])
        r2 = await sync_service.push(db_session, [flag_op])
        await db_session.refresh(entry)
        return r1[0]["status"], r2[0]["status"], entry

    # Body ties the desktop edit (desktop wins), flag is a second later.
    desktop_at = datetime(2026, 1, 1, 0, 0, 10)
    s1, s2, entry = await scenario(
        "lock-split-a", desktop_at, "2026-01-01 00:00:10", "2026-01-01 00:00:11"
    )
    assert (s1, s2) == ("superseded", "superseded")
    assert entry.body == "desktop plaintext" and not entry.is_encrypted

    # Body is newer than the desktop edit: both halves apply.
    s1, s2, entry = await scenario(
        "lock-split-b", desktop_at, "2026-01-01 00:00:20", "2026-01-01 00:00:20"
    )
    assert (s1, s2) == ("applied", "applied")
    assert entry.body == token and entry.is_encrypted


async def test_retried_phone_edit_is_not_mistaken_for_a_desktop_edit(db_session):
    """The desktop applied a phone edit but the answer was lost. The retry,
    and the phone's later edit queued behind it, still carry the old base.
    The group is stamped with the phone's edit time, so neither is taken for
    a newer desktop edit: the later phone edit ends up on the desktop."""
    from datetime import datetime

    entry = await _note_entry_fixture(db_session)
    # The phone's base and both edits lie well before the desktop receives
    # them (an offline phone), so receipt time is clearly "later".
    old = datetime(2026, 1, 1)
    entry.updated_at = entry.sync_content_at = old
    await db_session.commit()
    base = "2026-01-01 00:00:00"
    first, second = "2026-01-01 00:00:10", "2026-01-01 00:00:20"

    def op(edited_at, body):
        return {
            **_stale_edit(entry.uuid, edited_at, "content", {"body": body}),
            "base_updated_at": base,
        }

    assert (await sync_service.push(db_session, [op(first, "p1")]))[0]["status"] == "applied"
    # Answer lost: the phone retries P1 and sends P2, both on the old base.
    results = await sync_service.push(db_session, [op(first, "p1"), op(second, "p2")])
    assert results[1]["status"] == "applied", results
    await db_session.refresh(entry)
    assert entry.body == "p2"


async def test_two_saves_in_one_second_both_move_updated_at(db_session):
    """Every save moves updated_at past its previous value, so a pull cursor
    that saw the first save (or a re-stamp ahead of wall time) still sees
    the second."""
    entry = await _note_entry_fixture(db_session)
    await db_session.refresh(entry)
    stamps = [entry.updated_at]
    for title in ("one", "two"):
        entry.title = title
        await db_session.commit()
        await db_session.refresh(entry)
        stamps.append(entry.updated_at)
    assert stamps[0] < stamps[1] < stamps[2]


async def test_rows_created_after_an_upgrade_get_stamps(db_session):
    """Upgraded databases have no column default for the stamps; the flush
    hook fills them for new rows."""
    from sqlalchemy import text

    from app.core.database import _migrate_schema
    from app.models.note import Note

    engine = db_session.bind
    async with engine.begin() as conn:
        for group in ("content", "meta", "flags"):
            await conn.execute(text(f"ALTER TABLE notes DROP COLUMN sync_{group}_at"))
        await _migrate_schema(conn)
    note = Note(title="after upgrade", body="b", uuid="after-upgrade")
    db_session.add(note)
    await db_session.commit()
    await db_session.refresh(note)
    assert note.sync_content_at and note.sync_meta_at and note.sync_flags_at


async def test_desktop_edit_after_a_future_restamp_still_counts_as_a_change(db_session):
    """A row re-stamped ahead of wall time hands the phone that stamp as its
    base. A desktop edit made before wall time catches up must still stamp
    its group past that base, so an older phone edit can't overwrite it."""
    from datetime import datetime

    entry = await _note_entry_fixture(db_session)
    future = datetime(2099, 1, 1)
    entry.updated_at = entry.sync_content_at = future
    await db_session.commit()

    entry.body = "desktop edit"
    await db_session.commit()
    await db_session.refresh(entry)
    assert entry.sync_content_at > future
    assert entry.updated_at > future

    op = {
        **_stale_edit(entry.uuid, "2026-06-01 00:00:00"),
        "base_updated_at": "2099-01-01 00:00:00",
    }
    results = await sync_service.push(db_session, [op])
    assert results[0]["status"] == "superseded"
    await db_session.refresh(entry)
    assert entry.body == "desktop edit"


async def test_bulk_writes_move_updated_at_past_a_future_stamp(db_session, client):
    """The deduplicate soft-delete and the title backfill are bulk UPDATEs;
    they too must move updated_at forward, never back to wall time."""
    from datetime import date, datetime

    from app.models.entry import Entry

    future = datetime(2099, 1, 1)
    a = Entry(uuid="dup-a", entry_date=date(2026, 12, 1), title="same", body="same body")
    b = Entry(uuid="dup-b", entry_date=date(2026, 12, 1), title="same", body="same body")
    untitled = Entry(uuid="untitled", entry_date=date(2026, 12, 2), title="", body="A first line")
    db_session.add_all([a, b, untitled])
    await db_session.flush()
    for row in (a, b, untitled):
        row.updated_at = future
    await db_session.commit()

    r = await client.post("/api/v1/entries/deduplicate")
    assert r.status_code == 200, r.text
    r = await client.post("/api/v1/entries/backfill-titles", params={"dry_run": False})
    assert r.status_code == 200, r.text

    db_session.expire_all()
    rows = (
        (
            await db_session.execute(
                select(Entry).where(Entry.uuid.in_(["dup-a", "dup-b", "untitled"]))
            )
        )
        .scalars()
        .all()
    )
    deleted = [row for row in rows if row.is_deleted]
    assert deleted and all(row.updated_at > future for row in deleted)
    titled = next(row for row in rows if row.uuid == "untitled")
    assert titled.title and titled.updated_at > future and titled.sync_meta_at > future


async def test_refused_note_lock_moves_updated_at_past_a_future_stamp(db_session):
    """Refusing a phone lock of a note with pages re-stamps the note so the
    phone re-pulls it; the re-stamp must move past a future stamp too."""
    import base64
    from datetime import datetime

    from app.models.note import NotePage

    future = datetime(2099, 1, 1)
    note = Note(title="paged", body="plain", uuid="future-paged", updated_at=future)
    db_session.add(note)
    await db_session.flush()
    db_session.add(NotePage(note_id=note.id, title="t", body="page", sort_order=0))
    await db_session.commit()

    token = base64.b64encode(b"n" * 12 + b"c" * 40).decode()
    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "notes",
                "op": "update",
                "uuid": "future-paged",
                "field_group": "content",
                "base_updated_at": "2099-01-01 00:00:00",
                "data": {"body": token},
            }
        ],
    )
    assert results[0]["status"] == "conflict"
    await db_session.refresh(note)
    assert note.updated_at > future
