"""Boot-time schema safety: removed-feature teardown must not touch live tables.

Regression for the 0.21.1 bug: the pre-2026 drop list still contained
``"tasks"``, so ``_drop_removed_feature_tables`` (which runs before
``create_all`` on every boot) wiped the modern task tree's table at each
restart. The lock below runs the exact boot sequence twice around an insert.
"""

from __future__ import annotations

from sqlalchemy import text


async def test_boot_teardown_preserves_tasks(db_engine: object) -> None:
    from app.core.database import _drop_removed_feature_tables
    from app.core.database import Base

    async with db_engine.begin() as conn:  # type: ignore[attr-defined]
        await conn.execute(
            text(
                "INSERT INTO tasks (title, status, priority, position, is_deleted) "
                "VALUES ('survive boot', 'todo', 'normal', 1.0, 0)"
            )
        )

    # Second boot: the same teardown + create_all sequence init_db runs.
    async with db_engine.begin() as conn:  # type: ignore[attr-defined]
        await _drop_removed_feature_tables(conn)
        await conn.run_sync(Base.metadata.create_all)

    async with db_engine.connect() as conn:  # type: ignore[attr-defined]
        rows = (await conn.execute(text("SELECT title FROM tasks"))).fetchall()

    assert [r[0] for r in rows] == ["survive boot"]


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
