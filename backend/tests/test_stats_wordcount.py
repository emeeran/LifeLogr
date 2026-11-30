"""word_count column + SUM-based stats (regression).

``get_stats`` used to select every entry body and re-count words in Python;
``get_calendar_month_light`` loaded whole bodies just to count them. Both now
read the maintained ``entries.word_count`` column — these tests pin the
invariant (same whitespace-run definition on create/update/merge, exact
totals, backfill equivalence) that makes the SUM trustworthy.
"""

from __future__ import annotations

from datetime import date

from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.database import _backfill_entry_word_counts
from app.schemas.entry import EntryCreate, EntryUpdate
from app.services.entry_service import EntryService, _word_count, invalidate_stats_cache

_BODIES = [
    "one two  three\nnfour",  # collapsed runs + newline delimiters
    "   ",  # whitespace-only → 0
    "",  # empty → 0
    "a b c d e f",
]

_RAW_INSERT = (
    "INSERT INTO entries (entry_date, body, is_deleted, is_encrypted, word_count) "
    "VALUES (:d, :b, :deleted, :encrypted, :wc)"
)


async def _python_total(db_session: AsyncSession) -> int:
    """The reference total: re-count bodies exactly as the old stats path did."""
    rows = await db_session.execute(
        text("SELECT body FROM entries WHERE is_deleted = 0 AND is_encrypted = 0")
    )
    return sum(_word_count(b) for (b,) in rows.all())


async def test_stats_sum_path_matches_python_recount(db_session: AsyncSession) -> None:
    """Entries written through the service carry a maintained count, so the
    SUM path must agree with a fresh Python re-count of the same bodies."""
    svc = EntryService(db_session)
    for i, body in enumerate(_BODIES):
        await svc.create(EntryCreate(entry_date=date(2026, 6, 1 + i), body=body))
    # An encrypted row: body is ciphertext, count stored 0, excluded from
    # totals exactly as before.
    await db_session.execute(
        text(_RAW_INSERT),
        {"d": "2026-06-10", "b": "cipher text", "deleted": 0, "encrypted": 1, "wc": 0},
    )
    await db_session.commit()

    stats = await EntryService(db_session).get_stats()
    assert stats.total_words == await _python_total(db_session)
    assert stats.total_words == 4 + 0 + 0 + 6
    assert stats.total_entries == len(_BODIES) + 1  # encrypted still counts as an entry


async def test_stats_fallback_and_backfill_equivalence(db_engine: AsyncEngine, db_session: AsyncSession) -> None:
    """Rows written before the column existed (NULL word_count) must not
    silently zero the totals: stats falls back to counting bodies until the
    boot backfill fills them, and the SUM path must produce the SAME total
    afterwards."""
    async with db_engine.begin() as conn:
        for i, body in enumerate(_BODIES):
            await conn.execute(
                text(_RAW_INSERT),
                {"d": f"2026-05-0{i + 1}", "b": body, "deleted": 0, "encrypted": 0, "wc": None},
            )

    before = await EntryService(db_session).get_stats()
    assert before.total_words == await _python_total(db_session), "NULL rows must not drop totals"

    async with db_engine.begin() as conn:
        await _backfill_entry_word_counts(conn)
    invalidate_stats_cache()

    after = await EntryService(db_session).get_stats()
    assert after.total_words == before.total_words == await _python_total(db_session)

    # The backfill is NULL-keyed, so a second run is a no-op.
    async with db_engine.begin() as conn:
        await _backfill_entry_word_counts(conn)
    invalidate_stats_cache()
    assert (await EntryService(db_session).get_stats()).total_words == after.total_words


async def test_word_count_maintained_on_create_update_and_merge(
    db_session: AsyncSession,
) -> None:
    svc = EntryService(db_session)
    entry = await svc.create(EntryCreate(entry_date=date(2026, 7, 1), body="one two three"))
    assert entry.word_count == 3

    # Body edits re-derive the count…
    updated = await svc.update(entry.id, EntryUpdate(body="now it holds five words"))
    assert updated.word_count == 5
    # …non-body patches must not disturb it.
    mood_only = await svc.update(entry.id, EntryUpdate(mood="calm"))
    assert mood_only.word_count == 5

    # Merge concatenates bodies — the survivor's count must follow ("---" is
    # a word under the whitespace-run definition).
    other = await svc.create(EntryCreate(entry_date=date(2026, 7, 1), body="four five"))
    merged = await svc.merge([entry.id, other.id])
    assert merged.body == "now it holds five words\n\n---\n\nfour five"
    assert merged.word_count == _word_count(merged.body) == 8


async def test_calendar_month_word_counts_come_from_the_column(client: AsyncClient) -> None:
    """The calendar projection selects word_count instead of loading bodies —
    identical numbers, including the whitespace-run and empty-body cases."""
    for i, body in enumerate(_BODIES):
        r = await client.post(
            "/api/v1/entries",
            json={"entry_date": f"2026-08-0{i + 1}", "body": body},
        )
        assert r.status_code in (200, 201), r.text

    r = await client.get("/api/v1/entries/calendar/2026/8")
    assert r.status_code == 200, r.text
    by_date = {i["entry_date"]: i for i in r.json()}
    assert [by_date[f"2026-08-0{i + 1}"]["word_count"] for i in range(len(_BODIES))] == [4, 0, 0, 6]
