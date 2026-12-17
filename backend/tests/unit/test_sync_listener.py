"""sync_listener tests — the only LAN-facing surface, previously untested.

``app/services/sync_listener.py`` runs a second uvicorn on the LAN interface
serving ONLY /api/v1/sync/* when ALLOW_DEVICE_SYNC is on. These tests pin the
three properties that make that safe and operable:

* the built app mounts the sync router and nothing else (attack surface);
* the start/stop lifecycle works on an ephemeral port and is idempotent;
* a bind failure (port already in use) logs and leaves the caller alive —
  uvicorn calls ``sys.exit(1)`` inside the daemon thread, which threading
  swallows, so ``start()`` itself can never raise from a bind error;
* ``_lan_ip()`` degrades to None on a host with no route to the LAN.
"""

from __future__ import annotations

import logging
import socket
import threading
import time
from collections.abc import Callable

from httpx import ASGITransport, AsyncClient

from app.services import sync_listener
from app.services.sync_listener import SyncListener, _build_app, ensure_sync_listener

_LISTENER_THREAD = "sync-listener"


def _free_port() -> int:
    """An OS-assigned port, released before the listener binds it.

    Small race by construction (the port is free when we ask, not when
    uvicorn binds) — a collision exercises the bind-failure path, which is
    itself under test here, so no retry loop.
    """
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _wait_for(predicate: Callable[[], bool], timeout: float = 10.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return predicate()


def _port_accepts(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            return True
    except OSError:
        return False


def _port_refused(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            return False
    except OSError:
        return True


def _listener_thread_count() -> int:
    return sum(1 for t in threading.enumerate() if t.name == _LISTENER_THREAD and t.is_alive())


class TestListenerAppIsSyncOnly:
    async def test_sync_router_mounted_no_other_router_no_docs(self, caplog) -> None:
        from app.main import app as main_app

        # Guard the guard: /api/v1/entries must exist on the MAIN app, so the
        # 404 below proves the listener app mounts nothing but /sync.
        paths = {getattr(r, "path", None) for r in main_app.routes}
        assert "/api/v1/entries" in paths

        with caplog.at_level(logging.INFO, logger="app.services.sync_listener"):
            transport = ASGITransport(app=_build_app())
            async with AsyncClient(transport=transport, base_url="http://listener") as c:
                # A sync route answers: media pull rejects the missing session
                # with 401 — a 404 would mean the sync router isn't mounted.
                r = await c.get("/api/v1/sync/media/pull/some-uuid")
                assert r.status_code == 401

                # Every other router is absent: paths the main app serves 404.
                assert (await c.get("/api/v1/entries")).status_code == 404
                assert (await c.get("/api/v1/notes")).status_code == 404
                assert (await c.get("/api/v1/settings")).status_code == 404

                # No docs/OpenAPI surface: docs_url/openapi_url are None.
                assert (await c.get("/docs")).status_code == 404
                assert (await c.get("/openapi.json")).status_code == 404

        # The request-logging middleware saw the request.
        assert any("GET /api/v1/sync/media/pull" in r.message for r in caplog.records)


class TestLifecycle:
    def test_start_stop_on_a_free_port(self) -> None:
        port = _free_port()
        listener = SyncListener()
        try:
            listener.start(host="127.0.0.1", port=port)
            assert _wait_for(lambda: listener.running), "listener must report running"
            assert _wait_for(lambda: _port_accepts(port)), "socket must accept connections"
        finally:
            listener.stop()
        assert not listener.running
        assert _wait_for(lambda: _port_refused(port)), "socket must be closed after stop"

    def test_start_is_idempotent_while_running(self) -> None:
        port = _free_port()
        listener = SyncListener()
        try:
            listener.start(host="127.0.0.1", port=port)
            assert _wait_for(lambda: listener.running)
            threads_before = _listener_thread_count()
            assert threads_before == 1

            listener.start(host="127.0.0.1", port=port)  # no-op second start
            assert listener.running
            assert _listener_thread_count() == threads_before, "no second server thread"
            assert _port_accepts(port)
        finally:
            listener.stop()

    def test_stop_is_safe_when_never_started_and_idempotent(self) -> None:
        listener = SyncListener()
        listener.stop()  # never started: both refs are None — must not raise
        assert not listener.running

        listener.start(host="127.0.0.1", port=_free_port())
        try:
            assert _wait_for(lambda: listener.running)
        finally:
            listener.stop()
        listener.stop()  # second stop: refs already cleared — must not raise
        assert not listener.running

    def test_restart_after_stop_binds_again(self) -> None:
        first_port = _free_port()
        listener = SyncListener()
        listener.start(host="127.0.0.1", port=first_port)
        assert _wait_for(lambda: listener.running)
        listener.stop()
        assert _wait_for(lambda: _port_refused(first_port))

        second_port = _free_port()
        try:
            listener.start(host="127.0.0.1", port=second_port)
            assert _wait_for(lambda: listener.running)
            assert _port_accepts(second_port)
        finally:
            listener.stop()

    def test_stop_clears_open_sessions(self) -> None:
        """FR-28: revoking/toggling device sync kills sessions immediately."""
        from app.services.sync_service import _sessions

        _sessions["test-listener-session"] = {"device_id": 1}
        listener = SyncListener()
        try:
            listener.start(host="127.0.0.1", port=_free_port())
            assert _wait_for(lambda: listener.running)
        finally:
            listener.stop()
        assert "test-listener-session" not in _sessions


class TestBindFailure:
    def test_port_in_use_logs_and_never_raises(self, caplog) -> None:
        port = _free_port()
        incumbent = SyncListener()
        second = SyncListener()
        try:
            incumbent.start(host="127.0.0.1", port=port)
            assert _wait_for(lambda: incumbent.running)

            # The contract: a bind failure is LOGGED (uvicorn's error plus the
            # listener's own warning) and start() returns normally — the
            # SystemExit uvicorn raises inside the daemon thread never reaches
            # the caller.
            with caplog.at_level(logging.WARNING, logger="app.services.sync_listener"):
                second.start(host="127.0.0.1", port=port)  # must not raise
                assert _wait_for(
                    lambda: any(
                        r.levelno >= logging.WARNING and "failed to start" in r.message
                        for r in caplog.records
                    ),
                    timeout=5.0,
                ), "the bind failure must be logged by the listener, not swallowed"
            assert not _wait_for(lambda: second.running, timeout=1.0)
            assert not second.running, "a failed bind must not report running"

            # The incumbent listener on that port is unaffected.
            assert incumbent.running
            assert _port_accepts(port)
        finally:
            incumbent.stop()
            second.stop()  # safe on a listener that never came up


class TestLanIp:
    """``_lan_ip`` uses a connect-to-10.255.255.255 routing-table probe.

    No packets leave the machine; the address comes from the routing table.
    On a loopback-only box (or no route to that range) connect() raises and
    the helper must return None — start() then falls back to 0.0.0.0.
    """

    class _FakeSocket:
        def __init__(
            self, local: tuple[str, int], connect_error: OSError | None = None
        ) -> None:
            self._local = local
            self._connect_error = connect_error
            self.closed = False

        def connect(self, address: tuple[str, int]) -> None:  # noqa: ARG002
            if self._connect_error is not None:
                raise self._connect_error

        def getsockname(self) -> tuple[str, int]:
            return self._local

        def close(self) -> None:
            self.closed = True

    def test_returns_the_routing_table_address(self, monkeypatch) -> None:
        fake = self._FakeSocket(local=("192.168.1.42", 54321))
        monkeypatch.setattr(socket, "socket", lambda *a, **k: fake)
        assert SyncListener._lan_ip() == "192.168.1.42"
        assert fake.closed, "the probe socket must be closed (finally block)"

    def test_no_route_to_host_returns_none(self, monkeypatch) -> None:
        fake = self._FakeSocket(
            local=("0.0.0.0", 0), connect_error=OSError("No route to host")
        )
        monkeypatch.setattr(socket, "socket", lambda *a, **k: fake)
        assert SyncListener._lan_ip() is None
        assert fake.closed

    def test_loopback_only_machine_returns_none(self, monkeypatch) -> None:
        fake = self._FakeSocket(
            local=("0.0.0.0", 0), connect_error=OSError("Network is unreachable")
        )
        monkeypatch.setattr(socket, "socket", lambda *a, **k: fake)
        assert SyncListener._lan_ip() is None


class TestEnsureToggle:
    """ensure_sync_listener drives the module singleton off the settings flag."""

    class _StubListener:
        starting = False

        @property
        def active(self) -> bool:
            return self.running

        def __init__(self) -> None:
            self.calls: list[str] = []

        @property
        def running(self) -> bool:
            return self.calls and self.calls[-1] == "start"

        def start(self) -> None:
            self.calls.append("start")

        def stop(self) -> None:
            self.calls.append("stop")

    def test_toggle_starts_and_stops_matching_state_only(self, monkeypatch) -> None:
        stub = self._StubListener()
        monkeypatch.setattr(sync_listener, "_listener", stub)

        monkeypatch.setattr(sync_listener.settings, "ALLOW_DEVICE_SYNC", True)
        ensure_sync_listener()
        assert stub.calls == ["start"]
        ensure_sync_listener()  # already running — no second start
        assert stub.calls == ["start"]

        monkeypatch.setattr(sync_listener.settings, "ALLOW_DEVICE_SYNC", False)
        ensure_sync_listener()
        assert stub.calls == ["start", "stop"]
        ensure_sync_listener()  # already stopped — no second stop
        assert stub.calls == ["start", "stop"]
