"""Backend webcam capture (desktop "Take photo").

A fake ``ffmpeg`` on PATH streams JPEG frames, so these run without a webcam:
frame splitting, device discovery, start/snapshot/stop, the token gate, the
strict-origin guard on start, and the idle watchdog that turns the light off.
"""

from __future__ import annotations

import asyncio
import os
import stat
import sys
from pathlib import Path

import pytest
from httpx import AsyncClient

from app.services import camera_service
from app.services.camera_service import (
    CameraDevice,
    CameraError,
    CameraManager,
    list_devices,
    split_jpegs,
)

_JPEG_A = b"\xff\xd8AAAA\xff\xd9"
_JPEG_B = b"\xff\xd8BBBB\xff\xd9"


class TestSplitJpegs:
    def test_complete_frames_pop_and_partial_stays(self):
        buf = bytearray(b"junk" + _JPEG_A + _JPEG_B + b"\xff\xd8par")
        assert split_jpegs(buf) == [_JPEG_A, _JPEG_B]
        assert bytes(buf) == b"\xff\xd8par"

    def test_no_start_marker_clears(self):
        buf = bytearray(b"noise")
        assert split_jpegs(buf) == []
        assert buf == bytearray()


class TestListDevices:
    def test_only_capture_nodes(self, tmp_path: Path):
        for node, index, name in (
            ("video0", "0", "Integrated Webcam"),
            ("video1", "1", "Integrated Webcam"),  # metadata node
            ("video2", "0", "USB Cam"),
        ):
            d = tmp_path / node
            d.mkdir()
            (d / "index").write_text(index + "\n")
            (d / "name").write_text(name + "\n")
        assert list_devices(tmp_path) == [
            CameraDevice("video0", "Integrated Webcam"),
            CameraDevice("video2", "USB Cam"),
        ]

    def test_missing_sysfs(self, tmp_path: Path):
        assert list_devices(tmp_path / "nope") == []


@pytest.fixture
def fake_ffmpeg(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """An ``ffmpeg`` that emits a JPEG every 50 ms until killed."""
    script = tmp_path / "ffmpeg"
    script.write_text(
        f"#!{sys.executable}\n"
        "import sys, time\n"
        "i = 0\n"
        "while True:\n"
        "    sys.stdout.buffer.write(b'\\xff\\xd8' + str(i).encode() + b'\\xff\\xd9')\n"
        "    sys.stdout.buffer.flush()\n"
        "    i += 1\n"
        "    time.sleep(0.05)\n"
    )
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ.get('PATH', '')}")
    monkeypatch.setattr(
        camera_service, "list_devices", lambda: [CameraDevice("video0", "Fake Cam")]
    )
    return script


class TestManager:
    async def test_start_snapshot_stop(self, fake_ffmpeg: Path):
        mgr = CameraManager()
        session = await mgr.start(None)
        try:
            first = await session.wait_frame(after=0, timeout=3)
            later = await session.wait_frame(after=session.frame_seq, timeout=3)
            assert first.startswith(b"\xff\xd8") and later != first
            assert mgr.require(session.token) is session
            with pytest.raises(CameraError):
                mgr.require("wrong-token")
        finally:
            await mgr.stop()
        assert not session.running
        with pytest.raises(CameraError):
            mgr.require(session.token)

    async def test_unknown_device(self, fake_ffmpeg: Path):
        with pytest.raises(CameraError, match="not found"):
            await CameraManager().start("video9")

    async def test_no_frames_is_an_error(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
        script = tmp_path / "ffmpeg"
        script.write_text(f"#!{sys.executable}\nimport sys\nsys.stderr.write('device busy\\n')\n")
        script.chmod(script.stat().st_mode | stat.S_IEXEC)
        monkeypatch.setenv("PATH", str(tmp_path))
        monkeypatch.setattr(camera_service, "list_devices", lambda: [CameraDevice("video0", "X")])
        with pytest.raises(CameraError):
            await CameraManager().start(None)

    async def test_idle_watchdog_stops_capture(
        self, fake_ffmpeg: Path, monkeypatch: pytest.MonkeyPatch
    ):
        monkeypatch.setattr(camera_service, "IDLE_TIMEOUT_S", 0.2)
        real_sleep = asyncio.sleep
        monkeypatch.setattr(camera_service.asyncio, "sleep", lambda _s: real_sleep(0.05))
        mgr = CameraManager()
        session = await mgr.start(None)
        for _ in range(60):
            if mgr.session is None:
                break
            await real_sleep(0.05)
        assert mgr.session is None
        assert not session.running

    async def test_missing_ffmpeg(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
        monkeypatch.setenv("PATH", str(tmp_path))
        monkeypatch.setattr(camera_service, "list_devices", lambda: [CameraDevice("video0", "X")])
        with pytest.raises(CameraError, match="ffmpeg"):
            await CameraManager().start(None)


class TestRoutes:
    async def test_start_snapshot_token_stop(
        self, client: AsyncClient, fake_ffmpeg: Path, monkeypatch: pytest.MonkeyPatch
    ):
        mgr = CameraManager()
        monkeypatch.setattr(camera_service, "camera", mgr)
        monkeypatch.setattr("app.routers.camera.camera", mgr)
        r = await client.post("/api/v1/camera/start", data={"device": "video0"})
        assert r.status_code == 200, r.text
        token = r.json()["token"]
        snap = await client.get("/api/v1/camera/snapshot", params={"token": token})
        assert snap.status_code == 200
        assert snap.headers["content-type"] == "image/jpeg"
        assert snap.content.startswith(b"\xff\xd8")
        bad = await client.get("/api/v1/camera/snapshot", params={"token": "nope"})
        assert bad.status_code == 503
        assert (await client.post("/api/v1/camera/stop", data={})).status_code == 200
        gone = await client.get("/api/v1/camera/snapshot", params={"token": token})
        assert gone.status_code == 503

    async def test_start_rejects_foreign_loopback_origin(self, client: AsyncClient):
        r = await client.post(
            "/api/v1/camera/start", data={}, headers={"Origin": "http://localhost:9999"}
        )
        assert r.status_code == 403
