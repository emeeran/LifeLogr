"""Boot-time schema safety: removed-feature teardown must not touch kept tables.

Regression for the 0.21.1 bug: the pre-2026 drop list still contained
``"tasks"``, so ``_drop_removed_feature_tables`` (which runs before
``create_all`` on every boot) wiped the task tree's table at each restart.

Calendar events, tasks and the legacy reminders table were later removed from
the app; their tables are deliberately left DORMANT (never dropped) so user
data survives in the DB file and in backups. The lock below runs the exact
boot sequence twice around an insert.
"""

from __future__ import annotations

from sqlalchemy import text

_DORMANT = ("events", "tasks", "reminders")


async def test_boot_keeps_removed_feature_tables_dormant(db_engine: object) -> None:
    from app.core.database import Base, _drop_removed_feature_tables, _migrate_schema

    async with db_engine.begin() as conn:  # type: ignore[attr-defined]
        for table in _DORMANT:
            await conn.execute(text(f"DROP TABLE IF EXISTS {table}"))
            await conn.execute(text(f"CREATE TABLE {table} (id INTEGER PRIMARY KEY, title TEXT)"))
            await conn.execute(text(f"INSERT INTO {table} (title) VALUES ('survive boot')"))

    # Two boots: the same teardown + create_all + migration sequence init_db runs.
    for _ in range(2):
        async with db_engine.begin() as conn:  # type: ignore[attr-defined]
            await _drop_removed_feature_tables(conn)
            await conn.run_sync(Base.metadata.create_all)
            await _migrate_schema(conn)

    async with db_engine.connect() as conn:  # type: ignore[attr-defined]
        for table in _DORMANT:
            rows = (await conn.execute(text(f"SELECT title FROM {table}"))).fetchall()
            assert [r[0] for r in rows] == ["survive boot"], table


async def test_boot_teardown_still_drops_legacy_tables(db_engine: object) -> None:
    """The legacy pre-2026 helper tables are still torn down (task_lists etc.)."""
    from app.core.database import _drop_removed_feature_tables

    async with db_engine.begin() as conn:  # type: ignore[attr-defined]
        for legacy in ("task_lists", "contacts", "email_accounts"):
            await conn.execute(
                text(f"CREATE TABLE {legacy} (id INTEGER PRIMARY KEY, name TEXT)")
            )

    async with db_engine.begin() as conn:  # type: ignore[attr-defined]
        await _drop_removed_feature_tables(conn)

    async with db_engine.connect() as conn:  # type: ignore[attr-defined]
        remaining = (
            await conn.execute(
                text(
                    "SELECT name FROM sqlite_master WHERE type='table' "
                    "AND name IN ('task_lists', 'contacts', 'email_accounts')"
                )
            )
        ).fetchall()

    assert remaining == []
