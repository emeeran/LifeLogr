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

    entry = Entry(entry_date=date(2026, 1, 1), body="x")
    db_session.add(entry)
    await db_session.flush()
    for i in range(3):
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

    second = await sync_service.media_manifest(
        db_session, after_id=first["next_after_id"], limit=2
    )
    assert [i["storage_path"] for i in second["items"]] == ["images/2.png"]
    assert second["next_after_id"] is None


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
    confirmed = await sync_service.pair_confirm(
        db_session, loop["pairing_id"], loop["code"], proof
    )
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
    page = await sync_service.changes(
        db_session, "", "entries", tombstone_cursor=t_old
    )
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
                "base_updated_at": "2026-12-30 00:00:00",  # newer: no conflict
                "data": {"body": "now with #sync"},
            }
        ],
    )
    assert results[0]["status"] == "applied"
    names = extract_hashtags("now with #sync")
    assert names == ["sync"]
    rows = (
        await db_session.execute(select(NoteTag).where(NoteTag.note_id == note.id))
    ).scalars().all()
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
                "base_updated_at": "2026-12-30 00:00:00",  # newer: no conflict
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


async def test_push_tasks_with_uuid_fk_resolution(db_session):
    from app.models.task import Task

    root = Task(title="Root", uuid="task-root-uuid")
    child = Task(title="Child", uuid="task-child-uuid", parent_id=None)
    db_session.add_all([root, child])
    await db_session.commit()
    root_id = root.id

    # Phone pushes a meta change naming the parent by UUID (integer ids
    # never cross the wire as identity — protocol §2).
    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "tasks",
                "op": "update",
                "uuid": "task-child-uuid",
                "field_group": "meta",
                "base_updated_at": "2026-12-30 00:00:00",  # newer: no conflict
                "data": {"parent_uuid": "task-root-uuid", "progress": 40},
            }
        ],
    )
    assert results[0]["status"] == "applied"
    await db_session.refresh(child)
    assert child.parent_id == root_id
    assert child.progress == 40

    # Clearing the parent: parent_uuid null promotes to root.
    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "tasks",
                "op": "update",
                "uuid": "task-child-uuid",
                "field_group": "meta",
                "base_updated_at": "2026-12-30 00:00:00",
                "data": {"parent_uuid": None},
            }
        ],
    )
    assert results[0]["status"] == "applied"
    await db_session.refresh(child)
    assert child.parent_id is None

    # Status transitions manage completed_at (service-managed, never sent).
    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "tasks",
                "op": "update",
                "uuid": "task-child-uuid",
                "field_group": "meta",
                "base_updated_at": "2026-12-30 00:00:00",
                "data": {"status": "done"},
            }
        ],
    )
    assert results[0]["status"] == "applied"
    await db_session.refresh(child)
    assert child.completed_at is not None
    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "tasks",
                "op": "update",
                "uuid": "task-child-uuid",
                "field_group": "meta",
                "base_updated_at": "2026-12-30 00:00:00",
                "data": {"status": "in_progress"},
            }
        ],
    )
    await db_session.refresh(child)
    assert child.completed_at is None


async def test_push_task_unresolvable_parent_promotes_to_root(db_session):
    from app.models.task import Task

    task = Task(title="T", uuid="task-orphan-uuid")
    db_session.add(task)
    await db_session.commit()

    # Phone-apply parity: an unresolvable parent promotes to root (the
    # relationship heals when the parent's next change re-pulls) — the op
    # is applied, never dropped.
    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "tasks",
                "op": "update",
                "uuid": "task-orphan-uuid",
                "field_group": "meta",
                "base_updated_at": "2026-12-30 00:00:00",
                "data": {"parent_uuid": "no-such-uuid"},
            }
        ],
    )
    assert results[0]["status"] == "applied"
    await db_session.refresh(task)
    assert task.parent_id is None


async def test_push_events_field_groups(db_session):
    from datetime import datetime

    from app.models.event import Event

    event = Event(
        title="Standup",
        start_at=datetime(2026, 12, 10, 9, 0),
        uuid="event-push-uuid",
    )
    db_session.add(event)
    await db_session.commit()

    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "events",
                "op": "update",
                "uuid": "event-push-uuid",
                "field_group": "meta",
                "base_updated_at": "2026-12-30 00:00:00",
                "data": {
                    "title": "Daily standup",
                    "recurrence": "weekly",
                    "weekdays": "0,3",
                    "start_at": "2026-12-07T09:00:00",
                },
            },
            {
                "entity": "events",
                "op": "update",
                "uuid": "event-push-uuid",
                "field_group": "content",
                "base_updated_at": "2026-12-30 00:00:00",
                "data": {"description": "sync sync sync"},
            },
        ],
    )
    assert [r["status"] for r in results] == ["applied", "applied"]
    await db_session.refresh(event)
    assert event.title == "Daily standup"
    assert event.recurrence == "weekly"
    assert event.weekdays == "0,3"
    assert event.start_at == datetime(2026, 12, 7, 9, 0)
    assert event.description == "sync sync sync"

    # Flags group: trash travels as data.
    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "events",
                "op": "update",
                "uuid": "event-push-uuid",
                "field_group": "flags",
                "base_updated_at": "2026-12-30 00:00:00",
                "data": {"is_deleted": True},
            }
        ],
    )
    assert results[0]["status"] == "applied"
    await db_session.refresh(event)
    assert event.is_deleted is True


async def test_push_task_create_with_parent_uuid(db_session):
    from app.models.task import Task

    root = Task(title="Root", uuid="task-create-root-uuid")
    db_session.add(root)
    await db_session.commit()

    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "tasks",
                "op": "create",
                "uuid": "task-create-child-uuid",
                "field_group": "meta",
                "data": {
                    "title": "Child",
                    "parent_uuid": "task-create-root-uuid",
                    "status": "todo",
                    "priority": "high",
                    "position": 0.0,
                },
            }
        ],
    )
    assert results[0]["status"] == "applied"
    child = (
        await db_session.execute(
            select(Task).where(Task.uuid == "task-create-child-uuid")
        )
    ).scalar_one()
    assert child.parent_id == root.id
    assert child.title == "Child"


async def test_push_rejects_bad_enum_and_leaves_row_untouched(db_session):
    from datetime import datetime

    from app.models.event import Event

    event = Event(
        title="Good", start_at=datetime(2026, 12, 10, 9, 0), uuid="event-enum-uuid"
    )
    db_session.add(event)
    await db_session.commit()
    before = event.title

    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "events",
                "op": "update",
                "uuid": "event-enum-uuid",
                "field_group": "meta",
                "base_updated_at": "2026-12-30 00:00:00",
                "data": {"title": "Renamed", "recurrence": "fortnightly"},
            }
        ],
    )
    assert results[0]["status"] == "rejected"
    await db_session.refresh(event)
    assert event.title == before, "a rejected op leaves the row untouched"
    assert event.recurrence is None


async def test_push_rejects_cycle_parent(db_session):
    from app.models.task import Task

    root = Task(title="R", uuid="task-cycle-root")
    child = Task(title="C", uuid="task-cycle-child", parent_id=None)
    db_session.add_all([root, child])
    await db_session.commit()
    child.parent_id = root.id
    await db_session.commit()

    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "tasks",
                "op": "update",
                "uuid": "task-cycle-root",
                "field_group": "meta",
                "base_updated_at": "2026-12-30 00:00:00",
                "data": {"parent_uuid": "task-cycle-child"},
            }
        ],
    )
    assert results[0]["status"] == "rejected"
    assert "cycle" in results[0]["detail"]


async def test_push_coerces_task_datetimes_and_event_until(db_session):
    from datetime import date, datetime

    from app.models.event import Event
    from app.models.task import Task

    task = Task(title="T", uuid="task-dt-uuid")
    event = Event(
        title="E", start_at=datetime(2026, 12, 10, 9, 0), uuid="event-dt-uuid"
    )
    db_session.add_all([task, event])
    await db_session.commit()

    results = await sync_service.push(
        db_session,
        [
            {
                "entity": "tasks",
                "op": "update",
                "uuid": "task-dt-uuid",
                "field_group": "meta",
                "base_updated_at": "2026-12-30 00:00:00",
                "data": {"start_date": "2026-12-20T09:00:00", "due_date": "2026-12-21T17:00:00"},
            },
            {
                "entity": "events",
                "op": "update",
                "uuid": "event-dt-uuid",
                "field_group": "meta",
                "base_updated_at": "2026-12-30 00:00:00",
                "data": {
                    "until": "2027-01-31",
                    "recurrence": "daily",
                },
            },
            {
                "entity": "events",
                "op": "update",
                "uuid": "event-dt-uuid",
                "field_group": "flags",
                "base_updated_at": "2026-12-30 00:00:00",
                "data": {"is_deleted": True, "deleted_at": "2026-12-05T12:00:00"},
            },
        ],
    )
    assert [r["status"] for r in results] == ["applied", "applied", "applied"]
    await db_session.refresh(task)
    await db_session.refresh(event)
    assert task.start_date == datetime(2026, 12, 20, 9, 0)
    assert task.due_date == datetime(2026, 12, 21, 17, 0)
    assert event.until == date(2027, 1, 31)
    assert event.is_deleted is True
    assert event.deleted_at == datetime(2026, 12, 5, 12, 0)
