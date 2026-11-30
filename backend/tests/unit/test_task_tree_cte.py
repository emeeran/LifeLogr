"""T58d — TaskService tree walks as single recursive CTEs.

``_subtree_ids`` used to BFS one query per tree level and
``_would_create_cycle`` one query per ancestor. Both are now a single
``WITH RECURSIVE`` statement. These tests pin the semantics the swap must
preserve: the exact id sets, the ``include_deleted_only`` restore filter, and
cycle-safety on legacy cyclic rows (UNION drops re-emitted ids — the same
termination the old ``seen`` set gave).
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.task import Task
from app.services.task_service import TaskService

_DEPTH = 10  # levels: the old BFS would have issued one query per level


async def _chain(db_session: AsyncSession) -> list[int]:
    """A root with a single child chain of ``_DEPTH - 1`` descendants."""
    ids: list[int] = []
    parent: int | None = None
    for level in range(_DEPTH):
        task = Task(title=f"lvl{level}", parent_id=parent, position=float(level))
        db_session.add(task)
        await db_session.flush()
        ids.append(task.id)
        parent = task.id
    await db_session.commit()
    return ids


class TestSubtreeIds:
    async def test_whole_subtree_in_one_round_trip(
        self, db_session: AsyncSession, db_engine: Any
    ) -> None:
        from sqlalchemy import event as sa_event

        ids = await _chain(db_session)
        statement_count = {"n": 0}

        def _count(*args: Any, **kwargs: Any) -> None:
            statement_count["n"] += 1

        sa_event.listen(db_engine.sync_engine, "before_cursor_execute", _count)
        try:
            got = await TaskService(db_session)._subtree_ids(ids[0])
        finally:
            sa_event.remove(db_engine.sync_engine, "before_cursor_execute", _count)

        assert got == set(ids), "the CTE must collect exactly the BFS set"
        assert statement_count["n"] == 1, "one recursive CTE, not a query per level"

    async def test_leaf_subtree_is_just_the_leaf(self, db_session: AsyncSession) -> None:
        ids = await _chain(db_session)
        assert await TaskService(db_session)._subtree_ids(ids[-1]) == {ids[-1]}

    async def test_include_deleted_only_limits_to_trashed_rows(
        self, db_session: AsyncSession
    ) -> None:
        """Restore semantics: only the soft-deleted members come back, so a
        branch the user deleted separately is never resurrected."""
        root = Task(title="root", is_deleted=True)
        db_session.add(root)
        await db_session.flush()
        trashed = Task(title="trashed branch", parent_id=root.id, is_deleted=True)
        live = Task(title="live branch", parent_id=root.id)
        db_session.add_all([trashed, live])
        await db_session.flush()
        trashed_leaf = Task(title="trashed leaf", parent_id=trashed.id, is_deleted=True)
        db_session.add(trashed_leaf)
        await db_session.commit()

        svc = TaskService(db_session)
        assert await svc._subtree_ids(root.id) == {root.id, trashed.id, live.id, trashed_leaf.id}
        assert await svc._subtree_ids(root.id, include_deleted_only=True) == {
            root.id,
            trashed.id,
            trashed_leaf.id,
        }

    async def test_walk_terminates_on_cyclic_legacy_rows(
        self, db_session: AsyncSession
    ) -> None:
        """No service guard can create this shape, but legacy/imported data
        could: UNION's duplicate elimination must end the recursion."""
        a = Task(title="a")
        db_session.add(a)
        await db_session.flush()
        b = Task(title="b")
        db_session.add(b)
        await db_session.flush()
        await db_session.execute(
            text("UPDATE tasks SET parent_id = :b WHERE id = :a"), {"a": a.id, "b": b.id}
        )
        await db_session.execute(
            text("UPDATE tasks SET parent_id = :a WHERE id = :b"), {"a": a.id, "b": b.id}
        )
        await db_session.commit()

        assert await TaskService(db_session)._subtree_ids(a.id) == {a.id, b.id}
        assert await TaskService(db_session)._subtree_ids(b.id) == {a.id, b.id}


class TestWouldCreateCycle:
    async def test_nesting_under_descendant_is_detected(self, db_session: AsyncSession) -> None:
        ids = await _chain(db_session)
        root, leaf = ids[0], ids[-1]
        svc = TaskService(db_session)
        assert await svc._would_create_cycle(root, leaf) is True, "own descendant closes a cycle"
        assert await svc._would_create_cycle(leaf, root) is False, "an ancestor is fine"
        assert await svc._would_create_cycle(root, root) is True, "self-parenting is a cycle"

    async def test_ancestor_chain_is_walked_without_per_level_queries(
        self, db_session: AsyncSession, monkeypatch: Any
    ) -> None:
        ids = await _chain(db_session)
        root, leaf = ids[0], ids[-1]

        async def _no_per_level_queries(task_id: int) -> int | None:
            raise AssertionError(
                "the ancestor walk must be one recursive CTE, not a query per level"
            )

        monkeypatch.setattr(TaskService, "_parent_id", _no_per_level_queries)
        assert await TaskService(db_session)._would_create_cycle(root, leaf) is True

    async def test_terminates_on_cyclic_legacy_rows(self, db_session: AsyncSession) -> None:
        a = Task(title="a")
        db_session.add(a)
        await db_session.flush()
        b = Task(title="b")
        db_session.add(b)
        await db_session.flush()
        await db_session.execute(
            text("UPDATE tasks SET parent_id = :b WHERE id = :a"), {"a": a.id, "b": b.id}
        )
        await db_session.execute(
            text("UPDATE tasks SET parent_id = :a WHERE id = :b"), {"a": a.id, "b": b.id}
        )
        await db_session.commit()

        svc = TaskService(db_session)
        assert await svc._would_create_cycle(a.id, b.id) is True
        assert await svc._would_create_cycle(b.id, a.id) is True
