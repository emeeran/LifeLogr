"""Pull coverage for the Phase A sync entities (Android plan, docs/plans/
2026-12-04-android-plan.md §5 Phase A).

events, tasks, entry_events, entry_prompts and entry_sentiments joined
``_SYNC_TABLES`` — these tests pin the contract the phone's Rust store will
build against: every row pages through the keyset cursor exactly once with
its uuid and updated_at, bootstrap counts include the new entities, and a
legacy database that predates the columns is healed by the boot migration.
Tombstone coverage for the same tables lives in
``tests/integration/test_sync_tombstone_triggers.py``.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.database import _migrate_schema
from app.models.entry import Entry
from app.models.entry_event import EntryEvent
from app.models.event import Event
from app.models.reflection_prompt import EntryPrompt
from app.models.sentiment import EntrySentiment
from app.models.tag import EntryTag, Tag
from app.models.task import Task
from app.services import sync_service

_BASE = datetime(2026, 12, 1, 8, 0, 0, tzinfo=UTC).replace(tzinfo=None)

_NEW_ENTITIES = ("events", "tasks", "entry_events", "entry_prompts", "entry_sentiments")


async def _seed_entry(db_session: AsyncSession) -> int:
    entry = Entry(entry_date=date(2026, 12, 1), body="body", created_at=_BASE, updated_at=_BASE)
    db_session.add(entry)
    await db_session.flush()
    return entry.id


async def _pull_all(
    db_session: AsyncSession, entity: str, cursor: str = ""
) -> tuple[list[dict[str, object]], str]:
    """Page an entity to exhaustion with page size 1 (forces keyset resume)."""
    seen: list[dict[str, object]] = []
    while True:
        result = await sync_service.changes(db_session, cursor, entity)
        assert len(result["items"]) <= 1, "test pulls with page size 1"
        if not result["items"]:
            assert result["cursor"] == cursor, "an empty page must not move the cursor"
            return seen, cursor
        assert result["cursor"] != cursor, "a non-empty page must advance the cursor"
        seen.extend(result["items"])
        cursor = result["cursor"]


async def test_events_and_tasks_pull_incrementally(
    db_session: AsyncSession, monkeypatch
) -> None:
    """Seeded events + tasks page through the keyset cursor with their sync
    identity; soft-deleted rows travel too (trash is the tombstone source
    for these tables — the phone needs the is_deleted flag, not a tombstone)."""
    monkeypatch.setattr(sync_service, "_PAGE_SIZE", 1)
    event_ids: list[int] = []
    for i in range(3):
        event = Event(
            title=f"event {i}",
            start_at=_BASE + timedelta(hours=i),
            created_at=_BASE,
            updated_at=_BASE + timedelta(minutes=i),
        )
        db_session.add(event)
        await db_session.flush()
        event_ids.append(event.id)
    # A soft-deleted event still pulls (trash propagation, FR-21).
    trashed = Event(
        title="trashed",
        start_at=_BASE + timedelta(days=1),
        is_deleted=True,
        deleted_at=_BASE,
        created_at=_BASE,
        updated_at=_BASE + timedelta(minutes=10),
    )
    db_session.add(trashed)
    await db_session.flush()
    task_ids: list[int] = []
    for i in range(3):
        task = Task(
            title=f"task {i}",
            status="todo",
            position=float(i),
            created_at=_BASE,
            updated_at=_BASE + timedelta(minutes=20 + i),
        )
        db_session.add(task)
        await db_session.flush()
        task_ids.append(task.id)
    await db_session.commit()

    events, _ = await _pull_all(db_session, "events")
    assert [e["id"] for e in events] == [event_ids[0], event_ids[1], event_ids[2], trashed.id]
    for item in events:
        assert item["uuid"], "every pulled row must carry its sync uuid"
        assert item["updated_at"] is not None
    assert events[-1]["is_deleted"] == 1

    tasks, task_cursor = await _pull_all(db_session, "tasks")
    assert [t["id"] for t in tasks] == task_ids
    for item in tasks:
        assert item["uuid"]
        assert item["updated_at"] is not None

    # A re-pull with the final cursor is empty — the cursor advanced.
    final = await sync_service.changes(db_session, task_cursor, "tasks")
    assert final["items"] == []


async def test_enrichment_rows_pull(db_session: AsyncSession, monkeypatch) -> None:
    """entry_events / entry_prompts / entry_sentiments are read-only mirrors
    on the phone — they must page like any other entity once stamped."""
    monkeypatch.setattr(sync_service, "_PAGE_SIZE", 1)
    entry_id = await _seed_entry(db_session)
    db_session.add(
        EntryEvent(
            entry_id=entry_id, kind="weather", content="84 / 74 °F", label="clear",
            updated_at=_BASE,
        )
    )
    db_session.add(
        EntryPrompt(
            entry_id=entry_id, prompt_text="What mattered today?",
            created_at=_BASE, updated_at=_BASE + timedelta(minutes=1),
        )
    )
    db_session.add(
        EntrySentiment(
            entry_id=entry_id, primary_emotion="calm", intensity=5, valence=0.4,
            created_at=_BASE, updated_at=_BASE + timedelta(minutes=2),
        )
    )
    await db_session.commit()

    for entity in ("entry_events", "entry_prompts", "entry_sentiments"):
        items, _ = await _pull_all(db_session, entity)
        assert len(items) == 1, entity
        assert items[0]["uuid"], f"{entity} rows must carry their sync uuid"
        assert items[0]["updated_at"] is not None


async def test_bootstrap_manifest_counts_new_entities(db_session: AsyncSession) -> None:
    entry_id = await _seed_entry(db_session)
    db_session.add(Event(title="e", start_at=_BASE, created_at=_BASE, updated_at=_BASE))
    db_session.add(Task(title="t", status="todo", position=0.0, created_at=_BASE, updated_at=_BASE))
    db_session.add(EntryEvent(entry_id=entry_id, kind="weather", content="x", updated_at=_BASE))
    db_session.add(EntryPrompt(entry_id=entry_id, prompt_text="p", created_at=_BASE, updated_at=_BASE))
    db_session.add(
        EntrySentiment(entry_id=entry_id, primary_emotion="calm", intensity=5, valence=0.1, created_at=_BASE, updated_at=_BASE)
    )
    await db_session.commit()

    manifest = await sync_service.bootstrap_manifest(db_session)
    for entity in _NEW_ENTITIES:
        assert manifest["entities"][entity] == 1, f"{entity} missing from the bootstrap counts"


async def test_legacy_db_gains_columns_and_backfills(db_engine: AsyncEngine) -> None:
    """A database that created these tables before the sync columns existed
    is healed by the boot migration: uuid/updated_at re-added, uuid
    backfilled with random 32-hex, updated_at backfilled from created_at
    (epoch for the created_at-less entry_events), tombstone triggers and
    keyset indexes in place. Idempotent on a second run."""
    base = datetime(2026, 11, 1, 12, 0, 0)
    async with db_engine.begin() as conn:
        # A minimal entry to hang the child rows off.
        await conn.execute(
            text(
                "INSERT INTO entries (entry_date, body, is_deleted, is_encrypted, created_at,"
                " updated_at, uuid) VALUES ('2026-11-01', 'seed', 0, 0, :ts, :ts, 'aaaa')"
            ),
            {"ts": base.isoformat(sep=" ")},
        )

        # Simulate the pre-sync legacy shape: rebuild the five tables without
        # uuid/updated_at (dropping the tables drops their indexes too —
        # DROP COLUMN would fight the uuid UNIQUE constraint instead).
        # created_at stays where the legacy tables had it: present on
        # events/tasks/prompts/sentiments, absent on entry_events.
        legacy_ddl = {
            "events": (
                "CREATE TABLE events (id INTEGER PRIMARY KEY, title VARCHAR(255) NOT NULL,"
                " description VARCHAR, start_at DATETIME NOT NULL, end_at DATETIME,"
                " all_day BOOLEAN DEFAULT 0 NOT NULL, color VARCHAR(20),"
                " recurrence VARCHAR(10), interval INTEGER DEFAULT 1 NOT NULL,"
                " weekdays VARCHAR(13), until DATE, notify_at DATETIME, notified_at DATETIME,"
                " is_deleted BOOLEAN DEFAULT 0 NOT NULL, created_at DATETIME NOT NULL)"
            ),
            "tasks": (
                "CREATE TABLE tasks (id INTEGER PRIMARY KEY, title VARCHAR(255) NOT NULL,"
                " notes VARCHAR, status VARCHAR(20) DEFAULT 'todo' NOT NULL,"
                " priority VARCHAR(20) DEFAULT 'normal' NOT NULL, start_date DATETIME,"
                " due_date DATETIME, completed_at DATETIME, progress INTEGER, parent_id INTEGER,"
                " position FLOAT DEFAULT 0.0 NOT NULL, linked_entity_type VARCHAR(10),"
                " linked_entity_id INTEGER, is_deleted BOOLEAN DEFAULT 0 NOT NULL,"
                " deleted_at DATETIME, created_at DATETIME NOT NULL)"
            ),
            "entry_events": (
                "CREATE TABLE entry_events (id INTEGER PRIMARY KEY, entry_id INTEGER NOT NULL,"
                " kind VARCHAR(50) NOT NULL, content VARCHAR(500) NOT NULL, label VARCHAR(255))"
            ),
            "entry_prompts": (
                "CREATE TABLE entry_prompts (id INTEGER PRIMARY KEY, entry_id INTEGER,"
                " prompt_text VARCHAR(500) NOT NULL, created_at DATETIME)"
            ),
            "entry_sentiments": (
                "CREATE TABLE entry_sentiments (id INTEGER PRIMARY KEY, entry_id INTEGER,"
                " primary_emotion VARCHAR(50) NOT NULL, secondary_emotion VARCHAR(50),"
                " intensity INTEGER NOT NULL, valence FLOAT NOT NULL, created_at DATETIME)"
            ),
        }
        for table, ddl in legacy_ddl.items():
            await conn.execute(text(f"DROP TABLE IF EXISTS {table}"))
            await conn.execute(text(ddl))
            cols = {r[1] for r in (await conn.execute(text(f"PRAGMA table_info({table})"))).fetchall()}
            assert "uuid" not in cols and "updated_at" not in cols

        await conn.execute(
            text(
                "INSERT INTO events (title, start_at, all_day, interval, is_deleted, created_at)"
                " VALUES ('legacy event', :ts, 0, 1, 0, :ts)"
            ),
            {"ts": base.isoformat(sep=" ")},
        )
        await conn.execute(
            text(
                "INSERT INTO tasks (title, status, priority, position, is_deleted, created_at)"
                " VALUES ('legacy task', 'todo', 'normal', 0.0, 0, :ts)"
            ),
            {"ts": base.isoformat(sep=" ")},
        )
        await conn.execute(
            text("INSERT INTO entry_events (entry_id, kind, content) VALUES (1, 'weather', 'x')")
        )
        await conn.execute(
            text(
                "INSERT INTO entry_prompts (entry_id, prompt_text, created_at) VALUES (1, 'p', :ts)"
            ),
            {"ts": (base + timedelta(hours=2)).isoformat(sep=" ")},
        )
        await conn.execute(
            text(
                "INSERT INTO entry_sentiments (entry_id, primary_emotion, intensity, valence,"
                " created_at) VALUES (1, 'calm', 5, 0.3, :ts)"
            ),
            {"ts": (base + timedelta(hours=3)).isoformat(sep=" ")},
        )

        await _migrate_schema(conn)

        for table in _NEW_ENTITIES:
            cols = {r[1] for r in (await conn.execute(text(f"PRAGMA table_info({table})"))).fetchall()}
            assert "uuid" in cols, f"{table} must gain uuid"
            assert "updated_at" in cols, f"{table} must gain updated_at"

        # uuid backfilled with 32-hex for every legacy row…
        for table in _NEW_ENTITIES:
            uuids = (await conn.execute(text(f"SELECT uuid FROM {table}"))).scalars().all()
            assert uuids and all(u is not None and len(u) == 32 for u in uuids), (
                f"{table} uuid backfill missing"
            )
        # …updated_at from created_at where present, epoch for entry_events.
        ev = (await conn.execute(text("SELECT updated_at FROM events"))).scalar()
        assert str(ev) == base.isoformat(sep=" ")
        tk = (await conn.execute(text("SELECT updated_at FROM tasks"))).scalar()
        assert str(tk) == base.isoformat(sep=" ")
        ee = (await conn.execute(text("SELECT updated_at FROM entry_events"))).scalar()
        assert str(ee) == "1970-01-01 00:00:00"
        ep = (await conn.execute(text("SELECT updated_at FROM entry_prompts"))).scalar()
        assert str(ep) == (base + timedelta(hours=2)).isoformat(sep=" ")

        # Tombstone triggers + keyset indexes are (re)created.
        for table in _NEW_ENTITIES:
            trig = (
                await conn.execute(
                    text(
                        "SELECT name FROM sqlite_master WHERE type='trigger'"
                        f" AND name='sync_tombstone_{table}'"
                    )
                )
            ).scalar()
            assert trig is not None, f"tombstone trigger missing on {table}"
        for idx in ("ix_events_updated", "ix_tasks_updated", "ix_entry_events_updated"):
            row = (
                await conn.execute(
                    text("SELECT name FROM sqlite_master WHERE type='index' AND name = :n"),
                    {"n": idx},
                )
            ).scalar()
            assert row is not None, f"{idx} must be recreated"

        # Idempotent: a second run changes nothing.
        await _migrate_schema(conn)
        ev_again = (await conn.execute(text("SELECT updated_at FROM events"))).scalar()
        assert str(ev_again) == base.isoformat(sep=" ")


async def test_bootstrap_after_id_is_delete_proof(db_session: AsyncSession, monkeypatch) -> None:
    """Keyset bootstrap pages (``after_id``) cannot skip survivors when rows
    are purged between pages — the offset mode shifts; the id cursor cannot."""
    monkeypatch.setattr(sync_service, "_PAGE_SIZE", 50)
    entry_id = await _seed_entry(db_session)
    tag_ids = []
    for i in range(5):
        tag = Tag(name=f"bt{i}", created_at=_BASE, updated_at=_BASE + timedelta(seconds=i))
        db_session.add(tag)
        await db_session.flush()
        tag_ids.append(tag.id)
        db_session.add(EntryTag(entry_id=entry_id, tag_id=tag.id))
    await db_session.commit()

    # Page 1: everything.
    page1 = await sync_service.bootstrap_entity(db_session, "tags", 0, 200, after_id=None)
    assert len(page1["items"]) == 5
    assert page1["next_after_id"] == tag_ids[-1]

    # Delete a low-id row between pages: the id cursor still reaches the rest.
    await db_session.execute(text("DELETE FROM tags WHERE id = :i"), {"i": tag_ids[0]})
    await db_session.commit()
    page2 = await sync_service.bootstrap_entity(
        db_session, "tags", 0, 200, after_id=tag_ids[1]
    )
    assert [i["id"] for i in page2["items"]] == tag_ids[2:]


async def test_orm_inserts_stamp_updated_at_on_legacy_shaped_tables(
    db_engine,
) -> None:
    """The three enrichment tables get their sync columns via ALTER on
    upgraded DBs — with no DDL default. A Python-side model default must
    stamp every ORM insert immediately, or rows are invisible to the pull
    keyset until the next boot's backfill (CodeRabbit review, PR #28)."""
    from datetime import datetime

    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.models.entry_event import EntryEvent
    from app.models.reflection_prompt import EntryPrompt
    from app.models.sentiment import EntrySentiment

    base = datetime(2026, 11, 1, 12, 0, 0)
    legacy_ddl = {
        "entry_events": (
            "CREATE TABLE entry_events (id INTEGER PRIMARY KEY, entry_id INTEGER NOT NULL,"
            " kind VARCHAR(50) NOT NULL, content VARCHAR(500) NOT NULL, label VARCHAR(255))"
        ),
        "entry_prompts": (
            "CREATE TABLE entry_prompts (id INTEGER PRIMARY KEY, entry_id INTEGER,"
            " prompt_text VARCHAR(500) NOT NULL, created_at DATETIME)"
        ),
        "entry_sentiments": (
            "CREATE TABLE entry_sentiments (id INTEGER PRIMARY KEY, entry_id INTEGER,"
            " primary_emotion VARCHAR(50) NOT NULL, secondary_emotion VARCHAR(50),"
            " intensity INTEGER NOT NULL, valence FLOAT NOT NULL, created_at DATETIME)"
        ),
    }

    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO entries (entry_date, body, is_deleted, is_encrypted, created_at,"
                " updated_at, uuid) VALUES ('2026-11-01', 'seed', 0, 0, :ts, :ts, 'aaaa')"
            ),
            {"ts": base.isoformat(sep=" ")},
        )
        # Rebuild the three tables in their pre-sync legacy shape (no
        # uuid/updated_at) — dropping the tables takes their indexes with
        # them, avoiding the DROP COLUMN vs UNIQUE-index fight.
        for table, ddl in legacy_ddl.items():
            await conn.execute(text(f"DROP TABLE IF EXISTS {table}"))
            await conn.execute(text(ddl))

        from app.core.database import _migrate_schema

        await _migrate_schema(conn)

        # Raw SQL insert (no ORM): the ALTER-added column has no DDL
        # default, so this row stays NULL until the next boot's backfill —
        # the exact gap the Python-side default closes for ORM writers.
        await conn.execute(
            text("INSERT INTO entry_events (entry_id, kind, content) VALUES (1, 'weather', 'x')")
        )

    # The ORM path (weather service, Diarium import) must stamp updated_at
    # and uuid itself, on a fresh session against the migrated schema.
    factory = async_sessionmaker(db_engine, expire_on_commit=False)
    async with factory() as session:
        session.add(EntryEvent(entry_id=1, kind="weather", content="orm", label=None))
        session.add(EntryPrompt(entry_id=1, prompt_text="orm prompt"))
        session.add(EntrySentiment(entry_id=1, primary_emotion="calm", intensity=5, valence=0.1))
        await session.commit()

    async with db_engine.connect() as conn:
        for table, where in (
            ("entry_events", "content = 'orm'"),
            ("entry_prompts", "prompt_text = 'orm prompt'"),
            ("entry_sentiments", "primary_emotion = 'calm'"),
        ):
            rows = (
                await conn.execute(text(f"SELECT updated_at, uuid FROM {table} WHERE {where}"))
            ).fetchall()
            assert rows, table
            assert all(r[0] is not None for r in rows), (
                f"{table}: ORM insert must stamp updated_at even on an "
                "ALTER-added column (invisible to the pull keyset otherwise)"
            )
            assert all(r[1] is not None for r in rows), f"{table}: ORM insert must stamp uuid"
