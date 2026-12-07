"""Desktop webcam capture, run in the backend.

Why not the webview: WebKitGTK's getUserMedia delivers one or two frames from
a webcam and then stalls (the track stays "live", currentTime advances, no
new frames), so the editor's "Take photo" preview froze on a still. Voice
memos already capture in the backend for the same kind of reason
(``recording_service``), and this mirrors that design:

- ``ffmpeg`` reads the V4L2 device and writes a JPEG stream to stdout; the
  newest frame is kept in memory.
- The SPA shows ``GET /camera/stream`` (MJPEG, which ``<img>`` renders
  natively) and fetches ``GET /camera/snapshot`` for the photo.
- Every session has a random token the stream/snapshot URLs must carry, so
  another local page can't view frames, and ``POST /camera/start`` is under
  the strict-origin guard in ``main.py``.
- An idle watchdog stops capture when nothing has asked for a frame for
  ``IDLE_TIMEOUT_S``, so the webcam light can't stay on after a crashed or
  closed window.

Frames never touch the disk; only the snapshot the user inserts is uploaded,
through the ordinary media pipeline.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import secrets
import shutil
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger(__name__)

IDLE_TIMEOUT_S = 20.0
FIRST_FRAME_TIMEOUT_S = 8.0
_FPS = 15
_SOI, _EOI = b"\xff\xd8", b"\xff\xd9"
_MAX_BUFFER = 8 * 1024 * 1024  # a runaway stream can't grow memory unbounded
_SYSFS = Path("/sys/class/video4linux")


class CameraError(Exception):
    """Capture could not start or is not running."""


@dataclass(frozen=True)
class CameraDevice:
    id: str  # e.g. "video0"
    name: str


def list_devices(sysfs: Path = _SYSFS) -> list[CameraDevice]:
    """V4L2 capture nodes, named as the kernel names them.

    A UVC webcam exposes two nodes (capture + metadata); only ``index == 0``
    is the picture stream.
    """
    out: list[CameraDevice] = []
    if not sysfs.is_dir():
        return out
    for node in sorted(sysfs.glob("video*"), key=lambda p: int(p.name[5:] or 0)):
        try:
            index = (node / "index").read_text().strip()
            if index not in ("", "0"):
                continue
            name = (node / "name").read_text().strip() or node.name
        except OSError as e:
            logger.warning("Skipping camera node %s: %s", node, e)
            continue
        out.append(CameraDevice(id=node.name, name=name))
    return out


def split_jpegs(buf: bytearray) -> list[bytes]:
    """Pop every complete JPEG (SOI..EOI) off the front of ``buf``."""
    frames: list[bytes] = []
    while True:
        start = buf.find(_SOI)
        if start < 0:
            buf.clear()
            return frames
        end = buf.find(_EOI, start + 2)
        if end < 0:
            if start:
                del buf[:start]
            return frames
        frames.append(bytes(buf[start : end + 2]))
        del buf[: end + 2]


class CameraSession:
    """One running capture (one webcam can only be opened once)."""

    def __init__(self, device: CameraDevice) -> None:
        self.device = device
        self.token = secrets.token_urlsafe(24)
        self.frame: bytes | None = None
        self.frame_seq = 0
        self.last_access = time.monotonic()
        self._proc: asyncio.subprocess.Process | None = None
        self._reader: asyncio.Task[None] | None = None
        self._new_frame = asyncio.Condition()
        self._stopped = asyncio.Event()

    @property
    def running(self) -> bool:
        return not self._stopped.is_set()

    def touch(self) -> None:
        self.last_access = time.monotonic()

    async def start(self) -> None:
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise CameraError("ffmpeg is not installed (sudo apt install ffmpeg)")
        self._proc = await asyncio.create_subprocess_exec(
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "v4l2",
            "-i",
            f"/dev/{self.device.id}",
            "-vf",
            f"fps={_FPS}",
            "-c:v",
            "mjpeg",
            "-q:v",
            "3",
            "-f",
            "image2pipe",
            "-",
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        self._reader = asyncio.create_task(self._read())
        try:
            await self.wait_frame(after=0, timeout=FIRST_FRAME_TIMEOUT_S)
        except CameraError:
            detail = await self._stderr_tail()
            await self.stop()
            raise CameraError(detail or "The camera produced no picture") from None

    async def _read(self) -> None:
        assert self._proc and self._proc.stdout
        buf = bytearray()
        try:
            while chunk := await self._proc.stdout.read(65536):
                buf += chunk
                frames = split_jpegs(buf)
                if len(buf) > _MAX_BUFFER:
                    logger.warning("Camera stream sent %d bytes without a frame end", len(buf))
                    buf.clear()
                if frames:
                    async with self._new_frame:
                        self.frame = frames[-1]
                        self.frame_seq += 1
                        self._new_frame.notify_all()
        except Exception as e:  # noqa: BLE001 - reader must always mark the session stopped
            logger.warning("Camera reader for %s failed: %s", self.device.id, e)
        finally:
            self._stopped.set()
            async with self._new_frame:
                self._new_frame.notify_all()

    async def _stderr_tail(self) -> str:
        if not self._proc or not self._proc.stderr:
            return ""
        with contextlib.suppress(asyncio.TimeoutError):
            data = await asyncio.wait_for(self._proc.stderr.read(4096), timeout=0.5)
            return data.decode(errors="replace").strip().splitlines()[-1] if data.strip() else ""
        return ""

    async def wait_frame(self, after: int, timeout: float) -> bytes:
        """The first frame newer than sequence number ``after``."""

        async def _wait() -> bytes:
            async with self._new_frame:
                while self.frame_seq <= after or self.frame is None:
                    if self._stopped.is_set():
                        raise CameraError("The camera stopped")
                    await self._new_frame.wait()
                return self.frame

        try:
            return await asyncio.wait_for(_wait(), timeout=timeout)
        except TimeoutError:
            raise CameraError("The camera produced no picture") from None

    async def stop(self) -> None:
        proc, self._proc = self._proc, None
        if proc and proc.returncode is None:
            proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), timeout=3)
            except TimeoutError:
                logger.warning("ffmpeg for %s ignored SIGTERM; killing it", self.device.id)
                proc.kill()
                await proc.wait()
        if self._reader:
            with contextlib.suppress(asyncio.CancelledError):
                await self._reader
        self._stopped.set()


class CameraManager:
    """Owns the (single) active session plus its idle watchdog."""

    def __init__(self) -> None:
        self.session: CameraSession | None = None
        self._lock = asyncio.Lock()
        self._watchdog: asyncio.Task[None] | None = None

    async def start(self, device_id: str | None) -> CameraSession:
        devices = list_devices()
        if not devices:
            raise CameraError("No camera was found on this computer")
        device = next((d for d in devices if d.id == device_id), None) if device_id else devices[0]
        if device is None:
            raise CameraError(f"Camera {device_id} was not found")
        async with self._lock:
            if self.session and self.session.running and self.session.device == device:
                self.session.touch()
                return self.session
            await self._stop_locked()
            session = CameraSession(device)
            await session.start()
            self.session = session
            if self._watchdog is None or self._watchdog.done():
                self._watchdog = asyncio.create_task(self._watch())
            return session

    def require(self, token: str) -> CameraSession:
        s = self.session
        if s is None or not s.running or not secrets.compare_digest(s.token, token):
            raise CameraError("The camera is not running")
        s.touch()
        return s

    async def stop(self) -> None:
        async with self._lock:
            await self._stop_locked()

    async def _stop_locked(self) -> None:
        if self.session:
            await self.session.stop()
            self.session = None

    async def _watch(self) -> None:
        while self.session is not None:
            await asyncio.sleep(2)
            s = self.session
            if s and (not s.running or time.monotonic() - s.last_access > IDLE_TIMEOUT_S):
                logger.info("Camera %s idle; stopping capture", s.device.id)
                await self.stop()

    async def stream(self, session: CameraSession) -> AsyncIterator[bytes]:
        """multipart/x-mixed-replace body: one part per new frame."""
        seq = 0
        while session.running:
            try:
                frame = await session.wait_frame(after=seq, timeout=5)
            except CameraError:
                return
            seq = session.frame_seq
            session.touch()
            yield (
                b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                + str(len(frame)).encode()
                + b"\r\n\r\n"
                + frame
                + b"\r\n"
            )


camera = CameraManager()
