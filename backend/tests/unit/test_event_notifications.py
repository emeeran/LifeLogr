"""Event-notification arming: runtime re-sync + offline catch-up sweep.

Locks the two 0.21.1 regressions:
1. ``schedule_event_catchup`` crashed on the first pending event (aware-UTC
   ``now`` minus a naive-local ``notify_at``) and delivered nothing;
2. notification jobs were armed at boot only — creating/editing an event with
   a reminder while the app runs never scheduled it.
"""

from __future__ import annotations

from datetime import datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.event import Event
from app.services.scheduler_service import SchedulerService


@pytest.fixture(autouse=True)
def _clean_scheduler(monkeypatch, tmp_path):
    """Reset the scheduler singleton around each test (loop-bound)."""
    import app.services.scheduler_service as mod

    monkeypatch.setattr(mod, "_schedule_store_path", lambda: tmp_path / "s.json")
    try:
        if mod._scheduler is not None and mod._scheduler.running:
            mod._scheduler.shutdown(wait=False)
    except Exception:
        pass
    mod._scheduler = None
    yield
    try:
        if mod._scheduler is not None and mod._scheduler.running:
            mod._scheduler.shutdown(wait=False)
    except Exception:
        pass
    mod._scheduler = None


async def _mk_event(db: AsyncSession, **overrides: object) -> Event:
    payload: dict[str, object] = {
        "title": "Medicine",
        "start_at": datetime(2026, 11, 30, 10, 0, 0),
        "end_at": datetime(2026, 11, 30, 11, 0, 0),
    }
    payload.update(overrides)
    event = Event(**payload)  # type: ignore[arg-type]
    db.add(event)
    await db.commit()
    await db.refresh(event)
    return event


class TestCatchupSweep:
    async def test_pending_naive_notify_at_does_not_crash_sweep(
        self, db_session: AsyncSession
    ) -> None:
        """The sweep completes (and stamps) with a naive-local notify_at."""
        notify = datetime.now() - timedelta(hours=2)  # inside the 24h grace
        event = await _mk_event(db_session, notify_at=notify)
        assert event.notify_at is not None
        # Sanity: SQLite hands the naive value back naive (the old crash input).
        assert event.notify_at.tzinfo is None

        fired: list[int] = []

        async def _fake_fire(event_id: int) -> None:
            fired.append(event_id)

        import app.services.scheduler_service as mod

        orig = mod._fire_event
        mod._fire_event = _fake_fire  # type: ignore[assignment]
        try:
            await SchedulerService.schedule_event_catchup()  # must not raise
        finally:
            mod._fire_event = orig  # type: ignore[assignment]

        assert fired == [event.id]

    async def test_stale_beyond_grace_stamped_without_firing(
        self, db_session: AsyncSession
    ) -> None:
        notify = datetime.now() - timedelta(days=3)
        event = await _mk_event(db_session, notify_at=notify)
        await SchedulerService.schedule_event_catchup()
        await db_session.refresh(event)
        assert event.notified_at is not None

    async def test_one_bad_row_does_not_abort_sweep(self, db_session: AsyncSession) -> None:
        """A row whose notification fails can't starve the other events."""
        good = await _mk_event(db_session, notify_at=datetime.now() - timedelta(hours=1))
        bad = await _mk_event(db_session, notify_at=datetime.now() - timedelta(minutes=30))
        assert bad.id != good.id

        async def _fake_fire(event_id: int) -> None:
            if event_id == bad.id:
                raise RuntimeError("notify-de backend exploded")
            fired.append(event_id)

        fired: list[int] = []

        import app.services.scheduler_service as mod

        orig = mod._fire_event
        mod._fire_event = _fake_fire  # type: ignore[assignment]
        try:
            await SchedulerService.schedule_event_catchup()  # must not raise
        finally:
            mod._fire_event = orig  # type: ignore[assignment]

        assert good.id in fired


class TestRuntimeArming:
    async def test_create_with_notify_arms_job_without_restart(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        await SchedulerService.start()
        sched = SchedulerService.get_scheduler()
        assert sched.running

        notify = (datetime.now() + timedelta(hours=2)).isoformat()
        resp = await client.post(
            "/api/v1/events",
            json={
                "title": "Meeting",
                "start_at": "2026-11-30T10:00:00",
                "end_at": "2026-11-30T11:00:00",
                "notify_at": notify,
            },
        )
        assert resp.status_code == 201, resp.text
        event_id = resp.json()["id"]

        job = sched.get_job(f"event_notify_{event_id}")
        assert job is not None, "reminder created while running must arm immediately"

    async def test_delete_disarms_job(self, client: AsyncClient) -> None:
        await SchedulerService.start()
        sched = SchedulerService.get_scheduler()

        notify = (datetime.now() + timedelta(hours=3)).isoformat()
        created = await client.post(
            "/api/v1/events",
            json={
                "title": "Gone",
                "start_at": "2026-11-30T10:00:00",
                "end_at": "2026-11-30T11:00:00",
                "notify_at": notify,
            },
        )
        event_id = created.json()["id"]
        assert sched.get_job(f"event_notify_{event_id}") is not None

        await client.delete(f"/api/v1/events/{event_id}")
        assert sched.get_job(f"event_notify_{event_id}") is None

    async def test_update_notify_at_rearms_to_new_time(
        self, client: AsyncClient
    ) -> None:
        await SchedulerService.start()
        sched = SchedulerService.get_scheduler()

        notify = (datetime.now() + timedelta(hours=4)).isoformat()
        created = await client.post(
            "/api/v1/events",
            json={
                "title": "Moved",
                "start_at": "2026-11-30T10:00:00",
                "end_at": "2026-11-30T11:00:00",
                "notify_at": notify,
            },
        )
        event_id = created.json()["id"]

        later = datetime.now() + timedelta(days=1)
        await client.patch(f"/api/v1/events/{event_id}", json={"notify_at": later.isoformat()})
        job = sched.get_job(f"event_notify_{event_id}")
        assert job is not None
        armed = job.trigger.get_next_fire_time(None, None)  # type: ignore[union-attr]
        assert armed is not None
        # APScheduler renders the fire time in its own tzinfo — compare wall clocks.
        armed_naive = armed.replace(tzinfo=None) if armed.tzinfo else armed
        assert abs((armed_naive - later).total_seconds()) < 60
