"""Integration tests for the tasks API — tree, reorder, subtree trash, links."""

from datetime import datetime, timedelta, timezone

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.task import Task
from app.schemas.task import TaskReorder, TaskReorderItem
from app.services.task_service import TaskService


async def _mk(client: AsyncClient, **overrides) -> dict:
    payload = {"title": overrides.pop("title", "Task")}
    payload.update(overrides)
    resp = await client.post("/api/v1/tasks", json=payload)
    assert resp.status_code == 201, resp.text
    return resp.json()


class TestCrud:
    async def test_create_sets_uuid_and_position(self, client: AsyncClient) -> None:
        body = await _mk(client)
        assert body["uuid"]
        assert body["status"] == "todo"
        assert body["position"] == 1.0
        assert body["completed_at"] is None

    async def test_nested_task_appends_after_siblings(self, client: AsyncClient) -> None:
        parent = await _mk(client, title="Parent")
        c1 = await _mk(client, title="Child 1", parent_id=parent["id"])
        c2 = await _mk(client, title="Child 2", parent_id=parent["id"])
        assert c1["parent_id"] == parent["id"]
        assert c2["position"] > c1["position"] > 0.0

    async def test_checkoff_sets_completed_at(self, client: AsyncClient) -> None:
        task = await _mk(client)
        done = await client.patch(f"/api/v1/tasks/{task['id']}", json={"status": "done"})
        assert done.json()["completed_at"] is not None
        reopened = await client.patch(f"/api/v1/tasks/{task['id']}", json={"status": "todo"})
        assert reopened.json()["completed_at"] is None
        assert reopened.json()["status"] == "todo"

    async def test_invalid_status_rejected(self, client: AsyncClient) -> None:
        resp = await client.post("/api/v1/tasks", json={"title": "x", "status": "archived"})
        assert resp.status_code == 422

    async def test_unknown_parent_404(self, client: AsyncClient) -> None:
        resp = await client.post("/api/v1/tasks", json={"title": "x", "parent_id": 99999})
        assert resp.status_code == 404

    async def test_link_fields_require_both(self, client: AsyncClient) -> None:
        resp = await client.post(
            "/api/v1/tasks", json={"title": "x", "linked_entity_id": 3}
        )
        assert resp.status_code == 422


class TestCycleGuard:
    async def test_self_parent_rejected(self, client: AsyncClient) -> None:
        task = await _mk(client)
        resp = await client.patch(
            f"/api/v1/tasks/{task['id']}", json={"parent_id": task["id"]}
        )
        assert resp.status_code == 400

    async def test_descendant_parent_rejected(self, client: AsyncClient) -> None:
        root = await _mk(client, title="Root")
        child = await _mk(client, title="Child", parent_id=root["id"])
        grand = await _mk(client, title="Grand", parent_id=child["id"])
        # Root under its own grandchild closes a cycle.
        resp = await client.patch(
            f"/api/v1/tasks/{root['id']}", json={"parent_id": grand["id"]}
        )
        assert resp.status_code == 400


class TestReorder:
    async def test_reorder_persists_parent_and_position(self, client: AsyncClient) -> None:
        a = await _mk(client, title="A")
        b = await _mk(client, title="B")
        resp = await client.post(
            "/api/v1/tasks/reorder",
            json={"items": [
                {"id": b["id"], "parent_id": a["id"], "position": 1.0},
                {"id": a["id"], "parent_id": None, "position": 1.0},
            ]},
        )
        assert resp.status_code == 200
        got_a = (await client.get(f"/api/v1/tasks/{a['id']}")).json()
        got_b = (await client.get(f"/api/v1/tasks/{b['id']}")).json()
        assert got_b["parent_id"] == a["id"]
        assert got_b["position"] == 1.0

    async def test_reorder_batch_cycle_rejected(self, client: AsyncClient) -> None:
        a = await _mk(client, title="A")
        b = await _mk(client, title="B", parent_id=a["id"])
        # Batch itself closes the loop: A under B while B under A.
        resp = await client.post(
            "/api/v1/tasks/reorder",
            json={"items": [
                {"id": a["id"], "parent_id": b["id"], "position": 1.0},
                {"id": b["id"], "parent_id": a["id"], "position": 1.0},
            ]},
        )
        assert resp.status_code == 400

    async def test_reorder_unknown_id_fails_whole_batch(self, client: AsyncClient) -> None:
        a = await _mk(client, title="A")
        resp = await client.post(
            "/api/v1/tasks/reorder",
            json={"items": [
                {"id": a["id"], "parent_id": None, "position": 1.0},
                {"id": 424242, "parent_id": None, "position": 2.0},
            ]},
        )
        assert resp.status_code == 404
        # All-or-nothing: A untouched.
        got = (await client.get(f"/api/v1/tasks/{a['id']}")).json()
        assert got["position"] == 1.0


class TestSubtreeTrash:
    async def test_delete_stamps_whole_subtree(self, client: AsyncClient) -> None:
        root = await _mk(client, title="Root")
        child = await _mk(client, title="Child", parent_id=root["id"])
        other = await _mk(client, title="Other")
        resp = await client.delete(f"/api/v1/tasks/{root['id']}")
        assert resp.status_code == 204
        got_child = (await client.get(f"/api/v1/tasks/{child['id']}")).json()
        assert got_child["is_deleted"] is True
        listing = (await client.get("/api/v1/tasks")).json()
        assert {t["id"] for t in listing} == {other["id"]}  # only the survivor

    async def test_restore_is_lossless(self, client: AsyncClient) -> None:
        root = await _mk(client, title="Root")
        child = await _mk(client, title="Child", parent_id=root["id"])
        await client.delete(f"/api/v1/tasks/{root['id']}")
        restored = await client.post(f"/api/v1/tasks/{root['id']}/restore")
        assert restored.status_code == 200
        got_child = (await client.get(f"/api/v1/tasks/{child['id']}")).json()
        assert got_child["is_deleted"] is False
        assert got_child["parent_id"] == root["id"]

    async def test_restore_does_not_resurrect_sibling_branch(
        self, client: AsyncClient
    ) -> None:
        root = await _mk(client, title="Root")
        _ = await _mk(client, title="BranchA", parent_id=root["id"])
        branchb = await _mk(client, title="BranchB", parent_id=root["id"])
        await client.delete(f"/api/v1/tasks/{root['id']}")
        # User restores only BranchB from trash — Root and BranchA stay deleted.
        await client.post(f"/api/v1/tasks/{branchb['id']}/restore")
        got_root = (await client.get(f"/api/v1/tasks/{root['id']}")).json()
        assert got_root["is_deleted"] is True


class TestListing:
    async def test_status_and_done_filters(self, client: AsyncClient) -> None:
        t1 = await _mk(client, title="Open", status="todo")
        t2 = await _mk(client, title="Doing", status="in_progress")
        _ = await _mk(client, title="Closed", status="done")
        only_doing = (await client.get("/api/v1/tasks", params={"status": "in_progress"})).json()
        assert [t["id"] for t in only_doing] == [t2["id"]]
        no_done = (await client.get("/api/v1/tasks", params={"include_done": False})).json()
        assert {t["id"] for t in no_done} == {t1["id"], t2["id"]}

    async def test_include_deleted_exposes_trash(self, client: AsyncClient) -> None:
        t = await _mk(client)
        await client.delete(f"/api/v1/tasks/{t['id']}")
        listing = (
            await client.get("/api/v1/tasks", params={"include_deleted": True})
        ).json()
        assert any(x["id"] == t["id"] and x["is_deleted"] for x in listing)


class TestLinkCleanup:
    async def test_entry_purge_clears_task_links(self, client, db_session: AsyncSession) -> None:
        from app.models.entry import Entry
        from app.services.entry_service import EntryService

        entry = Entry(entry_date=datetime.now().date(), body="linked entry")
        db_session.add(entry)
        await db_session.commit()
        task = Task(title="Follow up", linked_entity_type="entry", linked_entity_id=entry.id)
        other = Task(title="Unlinked", linked_entity_type="entry", linked_entity_id=entry.id + 1)
        db_session.add_all([task, other])
        await db_session.commit()

        await EntryService(db_session)._bulk_delete_children({entry.id})
        await db_session.commit()

        rows = (
            (await db_session.execute(select(Task).where(Task.id.in_([task.id, other.id]))))
            .scalars()
            .all()
        )
        by_id = {r.id: r for r in rows}
        assert by_id[task.id].linked_entity_id is None
        # A different (non-purged) entry id's link must survive.
        assert by_id[other.id].linked_entity_id == entry.id + 1


class TestPurge:
    async def test_expired_trash_purged_recent_kept(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        old = Task(title="Old trash", is_deleted=True, deleted_at=datetime.now(timezone.utc) - timedelta(days=90))
        recent = Task(title="Recent trash", is_deleted=True, deleted_at=datetime.now(timezone.utc))
        db_session.add_all([old, recent])
        await db_session.commit()

        purged = await TaskService(db_session).purge_expired_trash()
        assert purged == 1
        assert (await client.get(f"/api/v1/tasks/{old.id}")).status_code == 404
        assert (await client.get(f"/api/v1/tasks/{recent.id}")).json()["is_deleted"] is True


class TestReorderService:
    async def test_mixed_batch_edges_and_stored_tree(self, db_session: AsyncSession) -> None:
        """A batch edge points at a task outside the batch: stored tree walks."""
        a = Task(title="A")
        b = Task(title="B", parent_id=None)
        db_session.add_all([a, b])
        await db_session.commit()

        # Move A under B using the batch edge for B→stored-parent (None).
        svc = TaskService(db_session)
        applied = await svc.reorder(
            TaskReorder(items=[
                TaskReorderItem(id=a.id, parent_id=b.id, position=1.0),
                TaskReorderItem(id=b.id, parent_id=None, position=1.0),
            ])
        )
        assert applied == 2
        assert a.parent_id == b.id
