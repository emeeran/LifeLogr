"""Desktop device-sync settings: persisted toggle, status readout, pairing lookup.

The LAN listener itself is covered by ``test_sync_listener.py``; here we pin the
bits the desktop Settings → Sync screen depends on.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from httpx import AsyncClient

from app.core.config import settings
from app.services import settings_service, sync_service


@pytest.fixture(autouse=True)
def _reset_pairing_state():
    """Pairing windows and the toggle are process-global state."""
    previous = settings.ALLOW_DEVICE_SYNC
    sync_service._pairing_state.clear()
    sync_service._active_pairing_id = None
    yield
    sync_service._pairing_state.clear()
    sync_service._active_pairing_id = None
    settings.ALLOW_DEVICE_SYNC = previous


@pytest.fixture
def _isolated_data_dir(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(settings, "DATA_DIR", tmp_path)
    return tmp_path


def test_runtime_settings_roundtrips_device_sync_flag(_isolated_data_dir: Path) -> None:
    settings.ALLOW_DEVICE_SYNC = True
    settings_service.persist_runtime_settings()

    written = json.loads((_isolated_data_dir / ".runtime-settings.json").read_text())
    assert written["ALLOW_DEVICE_SYNC"] is True

    settings.ALLOW_DEVICE_SYNC = False
    settings_service.load_runtime_settings()
    assert settings.ALLOW_DEVICE_SYNC is True


async def test_settings_response_exposes_device_sync(client: AsyncClient) -> None:
    r = await client.get("/api/v1/settings")
    assert r.status_code == 200
    block = r.json()["device_sync"]
    assert set(block) == {"enabled", "running", "starting", "host", "port"}
    assert isinstance(block["enabled"], bool)
    assert isinstance(block["running"], bool)
    assert isinstance(block["host"], str)
    assert isinstance(block["port"], int)


async def test_device_sync_toggle_persists(
    client: AsyncClient, _isolated_data_dir: Path, monkeypatch
) -> None:
    import app.services.sync_listener as listener_mod

    monkeypatch.setattr(listener_mod, "ensure_sync_listener", lambda: None)

    r = await client.put("/api/v1/settings/device-sync", json={"enabled": True})
    assert r.status_code == 200
    body = r.json()
    assert body["persisted"] is True
    assert body["enabled"] is True
    assert settings.ALLOW_DEVICE_SYNC is True

    written = json.loads((_isolated_data_dir / ".runtime-settings.json").read_text())
    assert written["ALLOW_DEVICE_SYNC"] is True

    # Leave the process flag off for other tests.
    settings.ALLOW_DEVICE_SYNC = False


async def test_device_sync_toggle_reports_the_bind_outcome_not_the_launch(
    client: AsyncClient, _isolated_data_dir: Path, monkeypatch
) -> None:
    """Enabling used to read ``running`` the instant the server thread was
    launched — always False — so every toggle answered "not running" and the
    Devices panel toasted a bind failure. The PUT now waits for the bind."""
    import app.services.sync_listener as listener_mod

    state = {"polls": 0}

    def starting() -> bool:
        state["polls"] += 1
        return state["polls"] < 3  # still binding for the first two polls

    monkeypatch.setattr(listener_mod, "ensure_sync_listener", lambda: None)
    monkeypatch.setattr(listener_mod, "listener_starting", starting)
    monkeypatch.setattr(
        listener_mod,
        "sync_status",
        lambda: {
            "enabled": True,
            "running": state["polls"] >= 3,
            "host": "192.0.2.1",
            "port": 18766,
        },
    )

    r = await client.put("/api/v1/settings/device-sync", json={"enabled": True})
    body = r.json()
    assert state["polls"] >= 3, "the PUT waited for the listener to settle"
    assert body["listener_running"] is True
    assert body["detail"] == "Sync listener is running."

    settings.ALLOW_DEVICE_SYNC = False


async def test_device_sync_toggle_reports_a_failed_settings_write(
    client: AsyncClient, monkeypatch
) -> None:
    """A settings file that cannot be written must not read as persisted."""
    import app.routers.settings as settings_router
    import app.services.sync_listener as listener_mod

    monkeypatch.setattr(listener_mod, "ensure_sync_listener", lambda: None)
    monkeypatch.setattr(settings_router, "persist_runtime_settings", lambda: False)
    r = await client.put("/api/v1/settings/device-sync", json={"enabled": True})
    assert r.json()["persisted"] is False
    settings.ALLOW_DEVICE_SYNC = False


async def test_device_sync_slow_start_reads_as_starting_not_failed(
    client: AsyncClient, _isolated_data_dir: Path, monkeypatch
) -> None:
    import app.services.sync_listener as listener_mod

    async def no_wait(timeout: float = 5.0) -> None:
        return None

    monkeypatch.setattr(listener_mod, "ensure_sync_listener", lambda: None)
    monkeypatch.setattr(listener_mod, "wait_listener_settled", no_wait)
    monkeypatch.setattr(
        listener_mod,
        "sync_status",
        lambda: {
            "enabled": True,
            "running": False,
            "starting": True,
            "host": "192.0.2.1",
            "port": 18766,
        },
    )
    body = (await client.put("/api/v1/settings/device-sync", json={"enabled": True})).json()
    assert body["listener_running"] is False
    assert body["starting"] is True
    assert body["detail"] == "Sync listener is still starting."
    settings.ALLOW_DEVICE_SYNC = False


def test_disable_stops_a_listener_that_is_still_binding(monkeypatch) -> None:
    """Enable then disable before the bind: the start must be cancelled, or
    the thread binds afterwards and serves sync with the flag off."""
    import app.services.sync_listener as listener_mod

    calls: list[str] = []

    class Fake:
        # Binding finished between two reads: no longer "starting", not yet
        # observed "running" — only the thread/server ownership is reliable.
        running = False
        starting = False
        active = True

        def start(self) -> None:
            calls.append("start")

        def stop(self) -> None:
            calls.append("stop")

    monkeypatch.setattr(listener_mod, "_listener", Fake())
    monkeypatch.setattr(settings, "ALLOW_DEVICE_SYNC", False)
    listener_mod.ensure_sync_listener()
    assert calls == ["stop"]


async def test_pair_pending_empty_is_404(client: AsyncClient) -> None:
    r = await client.get("/api/v1/sync/pair/pending")
    assert r.status_code == 404


async def test_pair_pending_returns_window_without_code(client: AsyncClient) -> None:
    init = await client.post("/api/v1/sync/pair/init", json={"device_name": "phone"})
    assert init.status_code == 200
    started = init.json()
    assert started["code"].isdigit() and len(started["code"]) == 6

    r = await client.get("/api/v1/sync/pair/pending")
    assert r.status_code == 200
    pending = r.json()
    assert pending["pairing_id"] == started["pairing_id"]
    assert pending["salt"] == started["salt"]
    assert "code" not in pending
    assert pending["seconds_remaining"] > 0

    # Confirming consumes the window; nothing is pending afterwards.
    secret = sync_service.derive_pairing_secret(
        started["code"], started["salt"]
    )
    proof = sync_service.proof_of(secret, f"{started['pairing_id']}:phone")
    confirm = await client.post(
        "/api/v1/sync/pair/confirm",
        json={"pairing_id": started["pairing_id"], "code": started["code"], "proof": proof},
    )
    assert confirm.status_code == 200
    assert (await client.get("/api/v1/sync/pair/pending")).status_code == 404


def test_status_never_reports_neither_starting_nor_running_mid_bind(monkeypatch) -> None:
    """A bind that completes between the two reads must not read as
    "not starting, not running" (the panels would show a bind failure)."""
    import threading

    from app.services.sync_listener import SyncListener

    class Server:
        started = False

    listener = SyncListener()
    listener._server = Server()  # type: ignore[assignment]
    alive = threading.Event()
    listener._thread = threading.Thread(target=alive.wait, daemon=True)
    listener._thread.start()

    real_running = SyncListener.running.fget  # type: ignore[attr-defined]
    real_starting = SyncListener.starting.fget  # type: ignore[attr-defined]
    reads: list[str] = []

    def running(self: SyncListener) -> bool:
        value = real_running(self)
        reads.append("running")
        self._server.started = True  # the bind lands right after this read
        return value

    def starting(self: SyncListener) -> bool:
        value = real_starting(self)
        reads.append("starting")
        self._server.started = True  # ...or right after this one
        return value

    monkeypatch.setattr(SyncListener, "running", property(running))
    monkeypatch.setattr(SyncListener, "starting", property(starting))
    try:
        status = listener.status()
    finally:
        alive.set()
    assert status["running"] or status["starting"], status
