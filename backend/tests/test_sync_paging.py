"""Keyset pagination + dated pull-cursor regressions for mobile sync.

The pre-fix ``changes`` paged with ``LIMIT 50 ORDER BY id`` while advancing
the cursor to the page's max ``updated_at`` — rows with a higher id whose
updated_at fell inside the already-sent window were never sent (permanent
data loss on the phone), and the tables without ``updated_at`` re-sent
their first 50 rows forever, so anything past id 50 never arrived.
"""

from __future__ import annotations

import secrets
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.database import _migrate_schema
from app.models.entry import Entry
from app.models.note import Note, NoteTag
from app.models.tag import EntryTag, Tag
from app.services import sync_service

_BASE = datetime(2026, 11, 1, 0, 0, 0, tzinfo=UTC).replace(tzinfo=None)


async def _seed_entry(
    db_session: AsyncSession, *, entry_date: date, updated_at: datetime, body: str = "body"
) -> int:
    entry = Entry(
        entry_date=entry_date,
        body=body,
        created_at=updated_at,
        updated_at=updated_at,
    )
    db_session.add(entry)
    await db_session.flush()
    return entry.id


async def _pull_all(db_session: AsyncSession, entity: str, cursor: str = "") -> tuple[list[int], str]:
    """Page an entity to exhaustion with page size 1; returns (ids, final cursor)."""
    seen: list[int] = []
    while True:
        result = await sync_service.changes(db_session, cursor, entity)
        page_ids = [i["id"] for i in result["items"]]
        assert len(page_ids) <= 1, "test pulls with page size 1"
        seen.extend(page_ids)
        if not result["items"]:
            assert result["cursor"] == cursor, "an empty page must not move the cursor"
            return seen, cursor
        assert result["cursor"] != cursor, "a non-empty page must advance the cursor"
        cursor = result["cursor"]


async def test_keyset_pull_returns_every_row_exactly_once(
    db_session: AsyncSession, monkeypatch
) -> None:
    """Ids and updated_at run in opposite orders — the exact loss case.

    Old behaviour with page size 1: page 1 ordered by id returned the row
    with the LATEST updated_at (id 1, t=10:00), so the cursor jumped to
    10:00 and every remaining row (t=05:00, t=07:30) failed ``> cursor``
    forever — stranded phone-side. Keyset ordering must deliver all of them.
    """
    monkeypatch.setattr(sync_service, "_PAGE_SIZE", 1)
    ids = [
        await _seed_entry(
            db_session,
            entry_date=date(2026, 11, 1),
            updated_at=_BASE + timedelta(hours=10),
        ),  # id 1 — newest timestamp, lowest id
        await _seed_entry(db_session, entry_date=date(2026, 11, 1), updated_at=_BASE + timedelta(hours=5)),
        await _seed_entry(
            db_session, entry_date=date(2026, 11, 1), updated_at=_BASE + timedelta(hours=7, minutes=30)
        ),
    ]
    await db_session.commit()

    seen, final_cursor = await _pull_all(db_session, "entries")
    # Arrival order follows (updated_at, id), not id.
    assert seen == [ids[1], ids[2], ids[0]]
    # …and the final cursor is the page's last row in that order, its stored
    # timestamp text verbatim (SQLAlchemy binds always carry microseconds).
    assert final_cursor == f"{(_BASE + timedelta(hours=10)).isoformat(sep=' ', timespec='microseconds')}|{ids[0]}"


async def test_keyset_pull_pages_inside_a_shared_timestamp_group(
    db_session: AsyncSession, monkeypatch
) -> None:
    """Rows sharing one updated_at must all arrive — the cursor's key, not
    the timestamp alone, resumes inside the group (and never loops)."""
    monkeypatch.setattr(sync_service, "_PAGE_SIZE", 1)
    shared = _BASE + timedelta(days=1, hours=8)
    ids = [
        await _seed_entry(db_session, entry_date=date(2026, 11, 2), updated_at=shared)
        for _ in range(3)
    ]
    ids.append(
        await _seed_entry(
            db_session, entry_date=date(2026, 11, 2), updated_at=shared + timedelta(hours=1)
        )
    )
    await db_session.commit()

    seen, _ = await _pull_all(db_session, "entries")
    assert seen == ids


async def test_v1_bare_timestamp_cursor_still_works(db_session: AsyncSession, monkeypatch) -> None:
    """A pre-keyset cursor (bare timestamp) parses leniently: the boundary
    group is re-pulled once (LWW-skipped downstream) instead of rows being
    lost, older rows stay excluded, and paging still terminates."""
    monkeypatch.setattr(sync_service, "_PAGE_SIZE", 1)
    boundary = _BASE + timedelta(days=2, hours=6)
    before = await _seed_entry(
        db_session, entry_date=date(2026, 11, 3), updated_at=boundary - timedelta(hours=3)
    )
    at_boundary = [
        await _seed_entry(db_session, entry_date=date(2026, 11, 3), updated_at=boundary)
        for _ in range(2)
    ]
    after = await _seed_entry(
        db_session, entry_date=date(2026, 11, 3), updated_at=boundary + timedelta(hours=3)
    )
    await db_session.commit()

    seen, _ = await _pull_all(db_session, "entries", boundary.isoformat(sep=" "))
    assert sorted(seen) == sorted([*at_boundary, after])
    assert before not in seen


async def test_current_timestamp_rows_share_a_second_and_still_page(
    db_session: AsyncSession, monkeypatch
) -> None:
    """Entries created through EntryService get server-side
    CURRENT_TIMESTAMP updated_at (second precision, no microseconds) —
    several rows share one second, and the boundary row's stored text must
    byte-match the cursor so the rest of the group still arrives."""
    from app.schemas.entry import EntryCreate
    from app.services.entry_service import EntryService

    monkeypatch.setattr(sync_service, "_PAGE_SIZE", 1)
    svc = EntryService(db_session)
    ids = [
        (await svc.create(EntryCreate(entry_date=date(2026, 11, 6), body=f"entry {i}"))).id
        for i in range(3)
    ]
    await db_session.commit()

    seen, _ = await _pull_all(db_session, "entries")
    assert sorted(seen) == sorted(ids)


async def test_unknown_entity_rejected(db_session: AsyncSession) -> None:
    try:
        await sync_service.changes(db_session, "", "not-a-table")
    except sync_service.SyncError as exc:
        assert exc.status == 400
    else:
        raise AssertionError("unknown entities must be rejected before any SQL is composed")


# ---------------------------------------------------------------------------
# T07: the five formerly-undated tables now pull incrementally
# ---------------------------------------------------------------------------


async def _seed_media(db_session: AsyncSession, entry_id: int, updated_at: datetime) -> int:
    row = await db_session.execute(
        text(
            "INSERT INTO media (entry_id, filename, media_type, file_size, storage_path,"
            " is_inline, uuid, updated_at) VALUES (:e, 'a.png', 'image', 10,"
            " 'images/a.png', 0, :u, :u_at)"
        ),
        {"e": entry_id, "u": secrets.token_hex(16), "u_at": updated_at},
    )
    assert row.lastrowid is not None
    return int(row.lastrowid)


async def test_media_pull_advances_past_the_first_page(db_session: AsyncSession) -> None:
    """55 rows against the real page size of 50: the second page must exist
    (previously the undated branch re-sent the first 50 by id forever, so
    rows past id 50 never reached the phone), and a re-pull with the final
    cursor must be empty — the cursor actually advanced."""
    entry_id = await _seed_entry(db_session, entry_date=date(2026, 11, 4), updated_at=_BASE)
    await db_session.flush()
    ids = [
        await _seed_media(db_session, entry_id, _BASE + timedelta(days=3) + timedelta(seconds=i))
        for i in range(55)
    ]
    await db_session.commit()

    page1 = await sync_service.changes(db_session, "", "media")
    assert len(page1["items"]) == 50
    page2 = await sync_service.changes(db_session, page1["cursor"], "media")
    assert len(page2["items"]) == 5
    assert [i["id"] for i in page2["items"]] == ids[50:]  # past id 50, in order
    page3 = await sync_service.changes(db_session, page2["cursor"], "media")
    assert page3["items"] == []
    assert page3["cursor"] == page2["cursor"]  # stable once exhausted


async def test_junction_tables_are_dated_and_page(db_session: AsyncSession, monkeypatch) -> None:
    """entry_tags has no ``id`` column at all — the tiebreaker is its
    (entry, tag) pair, and pages must cover every row exactly once."""
    monkeypatch.setattr(sync_service, "_PAGE_SIZE", 1)
    entry_id = await _seed_entry(db_session, entry_date=date(2026, 11, 5), updated_at=_BASE)
    tag_ids = []
    for i in range(4):
        tag = Tag(name=f"t{i}", created_at=_BASE, updated_at=_BASE + timedelta(seconds=i))
        db_session.add(tag)
        await db_session.flush()
        tag_ids.append(tag.id)
        db_session.add(EntryTag(entry_id=entry_id, tag_id=tag.id))
    await db_session.commit()

    tag_seen: list[int] = []
    cursor = ""
    while True:
        page = await sync_service.changes(db_session, cursor, "tags")
        if not page["items"]:
            break
        assert all("updated_at" in i for i in page["items"])
        tag_seen.extend(i["id"] for i in page["items"])
        cursor = page["cursor"]
    assert tag_seen == tag_ids

    seen: list[tuple[int, int]] = []
    cursor = ""
    while True:
        page = await sync_service.changes(db_session, cursor, "entry_tags")
        if not page["items"]:
            break
        seen.extend((i["entry_id"], i["tag_id"]) for i in page["items"])
        cursor = page["cursor"]
    assert seen == [(entry_id, t) for t in tag_ids]


async def test_note_tags_pull_reads_the_migration_column(
    db_session: AsyncSession, monkeypatch
) -> None:
    """note_tags' updated_at exists only via the boot migration (its ORM
    mapping in models/note.py cannot declare it) — the pull reads the real
    table columns, and the insert trigger keeps new rows visible to it."""
    # Bring the schema to the production shape: create_all (conftest) builds
    # the models' tables, the boot migration adds note_tags.updated_at + the
    # touch trigger.
    engine = db_session.bind
    assert engine is not None
    async with engine.begin() as conn:
        await _migrate_schema(conn)

    note = Note(folder_id=None, title="n", body="note body", created_at=_BASE, updated_at=_BASE)
    db_session.add(note)
    await db_session.flush()
    tag = Tag(name="note-tag", created_at=_BASE, updated_at=_BASE)
    db_session.add(tag)
    await db_session.flush()
    db_session.add(NoteTag(note_id=note.id, tag_id=tag.id))
    await db_session.commit()

    stamped = (
        await db_session.execute(
            text("SELECT updated_at FROM note_tags WHERE note_id = :n"), {"n": note.id}
        )
    ).scalar_one()
    assert stamped is not None, "the touch trigger must stamp new junction rows"

    monkeypatch.setattr(sync_service, "_PAGE_SIZE", 1)
    seen: list[tuple[int, int]] = []
    cursor = ""
    while True:
        page = await sync_service.changes(db_session, cursor, "note_tags")
        if not page["items"]:
            break
        for item in page["items"]:
            assert set(item) == {"note_id", "tag_id", "uuid", "updated_at"}
            assert item["updated_at"] is not None
            seen.append((item["note_id"], item["tag_id"]))
        cursor = page["cursor"]
    assert seen == [(note.id, tag.id)]


# ---------------------------------------------------------------------------
# The migration itself: legacy DBs gain the columns, backfilled
# ---------------------------------------------------------------------------


async def test_migration_adds_and_backfills_updated_at(db_engine: AsyncEngine) -> None:
    """A database created before these columns existed is healed by the boot
    migration: columns re-added, values backfilled from created_at where the
    table has one (epoch for the created_at-less junctions), trigger and
    keyset indexes in place."""
    base = datetime(2026, 10, 1, 12, 0, 0)
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO entries (entry_date, body, is_deleted, is_encrypted, created_at,"
                " updated_at, uuid) VALUES ('2026-10-01', 'seed', 0, 0, :ts, :ts, 'aaaa')"
            ),
            {"ts": base.isoformat(sep=" ")},
        )
        await conn.execute(
            text(
                "INSERT INTO media (entry_id, filename, media_type, file_size, storage_path,"
                " is_inline, uuid, created_at, updated_at)"
                " VALUES (1, 'legacy.png', 'image', 10, 'images/legacy.png', 0, 'bbbb',"
                " :ts, :ts)"
            ),
            {"ts": (base + timedelta(hours=1)).isoformat(sep=" ")},
        )
        await conn.execute(
            text(
                "INSERT INTO notes (title, body, is_deleted, is_encrypted, is_pinned, sort_order,"
                " uuid, created_at, updated_at) VALUES ('n', 'b', 0, 0, 0, 0, 'ffff', :ts, :ts)"
            ),
            {"ts": base.isoformat(sep=" ")},
        )
        await conn.execute(
            text(
                "INSERT INTO tags (name, is_tracker, uuid, created_at, updated_at)"
                " VALUES ('t', 0, 'dddd', :ts, :ts)"
            ),
            {"ts": base.isoformat(sep=" ")},
        )
        await conn.execute(
            text(
                "INSERT INTO entry_tags (entry_id, tag_id, uuid, updated_at)"
                " VALUES (1, 1, 'cccc', :ts)"
            ),
            {"ts": (base + timedelta(hours=2)).isoformat(sep=" ")},
        )
        await conn.execute(
            # note_tags has no ORM-mapped updated_at — the row starts NULL and
            # the migration's epoch backfill is what must fill it.
            text("INSERT INTO note_tags (note_id, tag_id, uuid) VALUES (1, 1, 'eeee')")
        )

        # Simulate the pre-column legacy shape: drop the model-declared
        # updated_at (and the indexes that reference it). note_tags needs no
        # drop — its ORM mapping never declared the column, so create_all
        # already left it in the legacy shape.
        for idx in (
            "ix_entry_tags_updated",
            "ix_note_tags_updated",
            "ix_media_updated",
            "ix_voice_recordings_updated",
            "ix_note_media_updated",
        ):
            await conn.execute(text(f"DROP INDEX IF EXISTS {idx}"))
        for table in ("entry_tags", "media", "voice_recordings", "note_media"):
            await conn.execute(text(f"ALTER TABLE {table} DROP COLUMN updated_at"))
        for table in ("entry_tags", "note_tags", "media", "voice_recordings", "note_media"):
            cols = {r[1] for r in (await conn.execute(text(f"PRAGMA table_info({table})"))).fetchall()}
            assert "updated_at" not in cols

        await _migrate_schema(conn)

        for table in ("entry_tags", "note_tags", "media", "voice_recordings", "note_media"):
            cols = {r[1] for r in (await conn.execute(text(f"PRAGMA table_info({table})"))).fetchall()}
            assert "updated_at" in cols, f"{table} must gain updated_at"

        # created_at-carrying tables backfill from it; junctions get the epoch.
        media_updated = (await conn.execute(text("SELECT updated_at FROM media WHERE id = 1"))).scalar()
        assert str(media_updated) == (base + timedelta(hours=1)).isoformat(sep=" ")
        et_updated = (await conn.execute(text("SELECT updated_at FROM entry_tags"))).scalar()
        assert str(et_updated) == "1970-01-01 00:00:00"
        nt_updated = (await conn.execute(text("SELECT updated_at FROM note_tags"))).scalar()
        assert str(nt_updated) == "1970-01-01 00:00:00"

        # The touch trigger and the keyset indexes are (re)created.
        trigger = (
            await conn.execute(
                text(
                    "SELECT name FROM sqlite_master WHERE type='trigger'"
                    " AND name='note_tags_touch_updated_at'"
                )
            )
        ).scalar()
        assert trigger is not None
        for idx in ("ix_entry_tags_updated", "ix_note_tags_updated", "ix_media_updated"):
            row = (
                await conn.execute(
                    text("SELECT name FROM sqlite_master WHERE type='index' AND name = :n"), {"n": idx}
                )
            ).scalar()
            assert row is not None, f"{idx} must be recreated"

        # Idempotent: a second run changes nothing.
        await _migrate_schema(conn)
        media_again = (await conn.execute(text("SELECT updated_at FROM media WHERE id = 1"))).scalar()
        assert str(media_again) == (base + timedelta(hours=1)).isoformat(sep=" ")
