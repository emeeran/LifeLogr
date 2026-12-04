"""Regression tests for the sync tombstone triggers (mobile sync FR-21).

The boot migration installs ``AFTER DELETE`` tombstone triggers on the tables
without a soft-delete column. The first version referenced ``OLD.id`` on every
table, but ``entry_tags`` / ``note_tags`` are composite-keyed junction tables
with no ``id`` column — so once the migration had run, *any* DELETE on them
failed with ``no such column: OLD.id`` (SQLite prepares the trigger body even
for statements that match zero rows). That broke tag removal, Empty Trash, and
the retention sweep on every migrated database, while the test suite stayed
green because ``conftest`` builds the schema via ``create_all`` — no triggers.

These tests install the real triggers via
``app.core.database._create_sync_tombstone_triggers`` and then exercise the
delete paths through the same SQL production uses.
"""

from datetime import date

from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import _create_sync_tombstone_triggers
from app.models.entry import Entry
from app.models.note import Note, NoteFolder, NoteTag
from app.models.tag import EntryTag, Tag


async def _install_triggers(db_session: AsyncSession) -> None:
    async with db_session.bind.begin() as conn:
        await _create_sync_tombstone_triggers(conn)


async def _tombstone(db_session: AsyncSession, entity: str, entity_id: int) -> tuple[int, str | None]:
    row = (
        await db_session.execute(
            text(
                "SELECT entity_id, uuid FROM sync_tombstones "
                "WHERE entity = :entity AND entity_id = :eid"
            ),
            {"entity": entity, "eid": entity_id},
        )
    ).first()
    assert row is not None, f"{entity} delete must record a tombstone keyed by the parent id"
    return row.entity_id, row.uuid


async def test_entry_tag_delete_writes_tombstone(db_session: AsyncSession) -> None:
    await _install_triggers(db_session)
    entry = Entry(entry_date=date(2026, 1, 1), title="e", body="body")
    tag = Tag(name="t")
    db_session.add_all([entry, tag])
    await db_session.flush()
    db_session.add(EntryTag(entry_id=entry.id, tag_id=tag.id))
    await db_session.commit()

    # The exact statement empty_trash / _bulk_delete_children issues — this is
    # what raised "no such column: OLD.id" before the fix.
    await db_session.execute(delete(EntryTag).where(EntryTag.entry_id == entry.id))
    await db_session.commit()

    _, uuid = await _tombstone(db_session, "entry_tags", entry.id)
    assert uuid is not None


async def test_note_tag_delete_writes_tombstone(db_session: AsyncSession) -> None:
    await _install_triggers(db_session)
    folder = NoteFolder(name="f")
    db_session.add(folder)
    await db_session.flush()
    note = Note(folder_id=folder.id, title="n", body="body")
    tag = Tag(name="t2")
    db_session.add_all([note, tag])
    await db_session.flush()
    db_session.add(NoteTag(note_id=note.id, tag_id=tag.id))
    await db_session.commit()

    await db_session.execute(delete(NoteTag).where(NoteTag.note_id == note.id))
    await db_session.commit()

    await _tombstone(db_session, "note_tags", note.id)


async def test_empty_trash_with_tagged_entry(db_session: AsyncSession) -> None:
    """The end-to-end path the UI hits: purge a tagged, soft-deleted entry."""
    from app.services.entry_service import EntryService

    await _install_triggers(db_session)
    entry = Entry(entry_date=date(2026, 1, 1), title="e", body="body")
    tag = Tag(name="t3")
    db_session.add_all([entry, tag])
    await db_session.flush()
    db_session.add(EntryTag(entry_id=entry.id, tag_id=tag.id))
    entry.is_deleted = True
    await db_session.commit()

    purged = await EntryService(db_session).empty_trash()
    await db_session.commit()
    assert purged == 1
    remaining = (
        await db_session.execute(select(Entry).where(Entry.id == entry.id))
    ).scalar_one_or_none()
    assert remaining is None
    # The junction row's tombstone landed with the parent's id as entity_id.
    await _tombstone(db_session, "entry_tags", entry.id)


async def test_idempotent_reinstall(db_session: AsyncSession) -> None:
    """The migration re-runs DROP+CREATE on every boot — twice must still work."""
    await _install_triggers(db_session)
    await _install_triggers(db_session)
    await db_session.execute(delete(Tag).where(1 == 0))
    await db_session.commit()


# ---------------------------------------------------------------------------
# Phase A (Android plan): events/tasks/enrichment tables joined the trigger
# set — purges and entry-cascade deletes must reach the phone as tombstones.
# ---------------------------------------------------------------------------


async def test_event_and_task_purge_write_tombstones(db_session: AsyncSession) -> None:
    from datetime import datetime

    from app.models.event import Event
    from app.models.task import Task

    await _install_triggers(db_session)
    event = Event(title="e", start_at=datetime(2026, 12, 1, 9, 0, 0))
    task = Task(title="t", status="todo", position=0.0)
    db_session.add_all([event, task])
    await db_session.commit()

    # The hard-delete path the purge endpoints and the daily trash sweep use.
    await db_session.execute(delete(Event).where(Event.id == event.id))
    await db_session.execute(delete(Task).where(Task.id == task.id))
    await db_session.commit()

    _, event_uuid = await _tombstone(db_session, "events", event.id)
    _, task_uuid = await _tombstone(db_session, "tasks", task.id)
    assert event_uuid is not None, "purged events must tombstone by uuid"
    assert task_uuid is not None


async def test_entry_purge_cascades_enrichment_tombstones(db_session: AsyncSession) -> None:
    """Deleting an entry CASCADEs to its enrichment rows — each cascade delete
    fires its own trigger, so the phone learns the weather/prompt/sentiment
    rows are gone (FR-21 propagation through entry purge)."""
    from datetime import date

    from app.models.entry_event import EntryEvent
    from app.models.reflection_prompt import EntryPrompt
    from app.models.sentiment import EntrySentiment

    await _install_triggers(db_session)
    entry = Entry(entry_date=date(2026, 12, 1), title="e", body="body")
    db_session.add(entry)
    await db_session.flush()
    ee = EntryEvent(entry_id=entry.id, kind="weather", content="84 / 74 °F")
    ep = EntryPrompt(entry_id=entry.id, prompt_text="p")
    es = EntrySentiment(entry_id=entry.id, primary_emotion="calm", intensity=5, valence=0.2)
    db_session.add_all([ee, ep, es])
    await db_session.commit()

    await db_session.execute(delete(Entry).where(Entry.id == entry.id))
    await db_session.commit()

    await _tombstone(db_session, "entry_events", ee.id)
    await _tombstone(db_session, "entry_prompts", ep.id)
    await _tombstone(db_session, "entry_sentiments", es.id)
