"""Device-sync LAN listener (D4) — a second uvicorn server bound to the LAN
interface serving ONLY /api/v1/sync/*, started when the owner enables
"Allow device sync" in Settings (default off).

Every /sync session route requires an open E2EE envelope; the listener never
exposes any other router, so the attack surface is the sync protocol alone.
"""

from __future__ import annotations

import threading

import logging

from collections.abc import Awaitable, Callable
from typing import TypedDict

import uvicorn
from fastapi import FastAPI, Request, Response

from app.core.config import settings
from app.routers.sync import router as sync_router
from app.services.sync_service import _sessions

logger = logging.getLogger(__name__)


class SyncStatus(TypedDict):
    enabled: bool
    running: bool
    starting: bool
    host: str
    port: int


def _build_app() -> FastAPI:
    """Minimal app: sync router only, no docs, no CORS loopback origins."""
    app = FastAPI(title="LifeSuvadi Sync", docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def _log_requests(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        import time as _time

        t0 = _time.monotonic()
        response = await call_next(request)
        logger.info(
            "listener: %s %s -> %s (%.1fms)",
            request.method,
            request.url.path,
            response.status_code,
            (_time.monotonic() - t0) * 1000,
        )
        return response

    app.include_router(sync_router)
    return app


class SyncListener:
    """Runs the sync app on a LAN interface inside a daemon thread."""

    def __init__(self) -> None:
        self._server: uvicorn.Server | None = None
        self._thread: threading.Thread | None = None
        self.host: str | None = None
        self.port: int | None = None

    @property
    def running(self) -> bool:
        return self._server is not None and self._server.started

    @property
    def starting(self) -> bool:
        """Thread launched, server not yet bound — neither up nor failed."""
        return (
            self._server is not None
            and not self._server.started
            and self._thread is not None
            and self._thread.is_alive()
        )

    @property
    def active(self) -> bool:
        """Owns a server or a live thread — binding, running, or winding down.

        Independent of ``server.started``: a disable that reads ``running``
        and then ``starting`` can miss the moment the bind completes between
        the two reads; this check cannot.
        """
        return self._server is not None or (
            self._thread is not None and self._thread.is_alive()
        )

    def status(self) -> SyncStatus:
        """State for the desktop Settings UI: flag, liveness, and address.

        ``starting`` is sampled BEFORE ``running``: a bind completing between
        the reads then shows as starting+running, never as neither (which the
        settings panels would report as a bind failure).
        """
        starting = self.starting
        running = self.running
        return {
            "enabled": bool(settings.ALLOW_DEVICE_SYNC),
            "running": running,
            "starting": starting,
            "host": self.host or self._lan_ip() or "0.0.0.0",
            "port": self.port or settings.SYNC_LISTENER_PORT,
        }

    def start(self, host: str | None = None, port: int | None = None) -> None:
        if self.running or self.starting:
            return
        bound_host = host or self._lan_ip() or "0.0.0.0"
        bound_port = port or settings.SYNC_LISTENER_PORT
        config = uvicorn.Config(
            _build_app(),
            host=bound_host,
            port=bound_port,
            log_level="warning",
        )
        server = uvicorn.Server(config)
        self._server = server
        self.host = bound_host
        self.port = bound_port
        self._thread = threading.Thread(
            target=self._run_server, args=(server,), daemon=True, name="sync-listener"
        )
        self._thread.start()
        logger.info("sync listener starting on %s:%s", config.host, config.port)

    def _run_server(self, server: uvicorn.Server) -> None:
        """Thread body — the daemon thread is the only place a bind failure lands.

        uvicorn reports a bind error on its own logger and then leaves via
        ``sys.exit(1)``; swallowing the SystemExit here turns that into a
        warning on OUR logger (visible in the app log) so a failed start
        degrades to "not running", never a crashed thread or caller.
        """
        try:
            server.run()
        except SystemExit:
            logger.warning(
                "sync listener failed to start on %s:%s (bind error logged by uvicorn)",
                server.config.host,
                server.config.port,
            )

    def stop(self) -> None:
        if self._server is not None:
            self._server.should_exit = True
        if self._thread is not None:
            self._thread.join(timeout=5)
        self._server = None
        self._thread = None
        # Sessions die with the listener (FR-28: revocation/toggle = immediate).
        _sessions.clear()
        logger.info("sync listener stopped")

    @staticmethod
    def _lan_ip() -> str | None:
        """The LAN interface address without opening a socket externally."""
        import socket

        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("10.255.255.255", 1))  # no packets leave; routing table only
            return str(s.getsockname()[0])
        except OSError:
            return None
        finally:
            s.close()


_listener = SyncListener()


def ensure_sync_listener() -> None:
    """Toggle the listener to match the settings flag (called on startup +
    from the settings PATCH path)."""
    if settings.ALLOW_DEVICE_SYNC:
        if not (_listener.running or _listener.starting):
            _listener.start()
    elif _listener.active:
        # A disable that lands while a start is still binding must stop it
        # too, or the thread binds afterwards and serves with sync off.
        _listener.stop()


def sync_status() -> SyncStatus:
    """Current listener state for the settings API/UI."""
    return _listener.status()


def listener_starting() -> bool:
    """True while a just-launched listener is still binding (see ``starting``)."""
    return _listener.starting


async def wait_listener_settled(timeout: float = 5.0) -> None:
    """Yield until a just-launched listener has bound or failed (bounded).

    ``start`` returns as soon as the server thread is launched; reading
    ``running`` straight away reported every fresh start as a bind failure
    (the Devices panel toasted "listener failed to start" on each toggle).
    """
    import asyncio

    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while listener_starting() and loop.time() < deadline:
        await asyncio.sleep(0.05)


def listener_running() -> bool:
    """Best-effort live state of the LAN listener.

    ``running`` goes false when the server thread dies (e.g. the LAN port
    was already taken), which is exactly the case the settings toggle must
    not paper over: the flag says "on" while no phone can connect.
    """
    return _listener.running
