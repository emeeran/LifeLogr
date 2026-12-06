"""Business logic for voice/audio-note recordings."""

from __future__ import annotations

import asyncio
import logging
import math
import operator
import threading
from array import array
from collections.abc import Iterator
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError, NotFoundError
from app.models.recording import VoiceRecording
from app.services.entry_service import get_entry_or_raise
from app.services.media_service import MediaService

logger = logging.getLogger(__name__)

# ── Live microphone capture (backend sidecar) ───────────────────────────────
# Audio notes are captured here in the backend process via sounddevice/PortAudio
# (PulseAudio/ALSA), not the webview's MediaRecorder, which is unreliable in the
# packaged WebKit2GTK build (0-byte files). Captures are conditioned (rumble
# high-pass + speech-level normalisation) and encoded to Ogg/Vorbis on stop —
# full-rate capture with Vorbis compression keeps files reasonable.
#
# Everything here is numpy-free on purpose: the raw stream hands us float32
# bytes, conditioning is plain-Python over ``array('f')``, and encoding goes
# through the system libsndfile (services/sndfile.py). numpy was the largest
# dependency of the frozen sidecar and this was its only user.

_RECORD_SAMPLE_RATE = 44100  # full-rate capture; avoids harsh device resampling
_RECORD_CHANNELS = 1

# Speech-level normalisation: cheap mics often record far too quiet, so the
# capture is brought up to a spoken-voice RMS (~ -20 dBFS). The gain is capped
# so the preamp noise floor of a near-silent capture isn't turned into hiss.
_TARGET_RMS = 0.10
_MAX_GAIN = 4.0
# First-order (6 dB/oct) high-pass: removes DC offset and desk/handling rumble
# a lap or handheld mic picks up, leaving the voice band untouched.
_HIGHPASS_CUTOFF_HZ = 90.0


def _condition_audio(samples: array[float], rate: int) -> array[float]:
    """High-pass + normalise captured mono float32 samples (``array('f')``)."""
    n = len(samples)
    if n == 0:
        return samples

    # One-pole RC high-pass: y[i] = a * (y[i-1] + x[i] - x[i-1]). Seeding
    # x[-1] with the first sample means a DC offset never produces a click.
    # Written as a generator feeding array() and map()-based reductions: the
    # per-sample work stays in C wherever it can (~0.5 s per captured minute).
    rc = 1.0 / (2.0 * math.pi * _HIGHPASS_CUTOFF_HZ)
    a = rc / (rc + 1.0 / rate)

    def _highpass() -> Iterator[float]:
        prev_x = samples[0]
        y = 0.0
        for x in samples:
            y = a * (y + x - prev_x)
            prev_x = x
            yield y

    filtered = array("f", _highpass())

    # Speech-level normalisation (RMS-targeted with a hard gain cap).
    rms = math.sqrt(sum(map(operator.mul, filtered, filtered)) / n)
    if rms < 1e-5:
        return filtered  # digital silence — nothing to scale
    gain = min(_TARGET_RMS / rms, _MAX_GAIN)
    if gain <= 1.0:
        return filtered
    if max(max(filtered), -min(filtered)) * gain <= 1.0:
        return array("f", map(gain.__mul__, filtered))  # no sample can clip
    return array("f", (min(1.0, max(-1.0, v * gain)) for v in filtered))


class _LiveRecording:
    """A single in-progress microphone capture (not DB-backed)."""

    def __init__(self, entry_id: int) -> None:
        self.entry_id = entry_id
        self.frames: list[bytes] = []
        self.stream: Any = None
        self.lock = threading.Lock()


# One active capture at a time — the desktop app is single-user.
_active_recording: _LiveRecording | None = None
_active_lock = threading.Lock()


def _open_input_stream(rec: _LiveRecording) -> Any:
    """Open and start a full-rate mono float32 RawInputStream on the default mic.

    sounddevice is imported lazily so the module (and the app) still load when
    the library is absent; the failure is surfaced only when recording starts.
    """
    import sounddevice as sd  # type: ignore[import-untyped]

    def _on_chunk(indata: Any, _frames: int, _time: Any, _status: Any) -> None:
        # Runs on PortAudio's audio thread — just buffer the float32 bytes
        # (the raw stream needs no numpy, unlike sd.InputStream).
        with rec.lock:
            rec.frames.append(bytes(indata))

    stream = sd.RawInputStream(
        samplerate=_RECORD_SAMPLE_RATE,
        channels=_RECORD_CHANNELS,
        dtype="float32",
        # Generous, stable buffers — priority is drop-free capture, not latency.
        blocksize=0,
        latency="high",
        callback=_on_chunk,
    )
    stream.start()
    return stream


def _frames_to_ogg(frames: list[bytes], rate: int) -> bytes:
    """Condition captured float32 frames and encode to Ogg/Vorbis in memory."""
    from app.services.sndfile import encode_ogg_vorbis

    samples = array("f")
    samples.frombytes(b"".join(frames))
    # libsndfile writes Ogg/Vorbis — Vorbis compression keeps full-rate mono
    # captures compact (~0.5 MB/min).
    return encode_ogg_vorbis(_condition_audio(samples, rate), rate)


class VoiceRecordingService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.media_svc = MediaService(db)

    async def upload(self, entry_id: int, filename: str, file_data: bytes) -> VoiceRecording:
        """Store an audio file, create media + recording records."""
        await get_entry_or_raise(self.db, entry_id, include_deleted=True)

        audio_format = self._detect_format(filename)
        media = await self.media_svc.upload(entry_id, filename, f"audio/{audio_format}", file_data)

        recording = VoiceRecording(
            entry_id=entry_id,
            media_id=media.id,
            duration_seconds=0.0,
            audio_format=audio_format,
        )
        self.db.add(recording)
        await self.db.commit()
        await self.db.refresh(recording)
        return recording

    async def start_recording(self, entry_id: int) -> None:
        """Begin capturing the default microphone for an entry."""
        global _active_recording
        await get_entry_or_raise(self.db, entry_id, include_deleted=True)

        with _active_lock:
            if _active_recording is not None:
                raise ConflictError("A recording is already in progress")
            rec = _LiveRecording(entry_id)
            try:
                rec.stream = await asyncio.to_thread(_open_input_stream, rec)
            except Exception as exc:
                logger.error("Failed to open microphone: %s", exc)
                raise RuntimeError(f"Could not open microphone: {exc}") from exc
            _active_recording = rec

    async def stop_recording(self) -> VoiceRecording:
        """Stop the active capture, encode it to Ogg/Vorbis, and persist it."""
        global _active_recording
        with _active_lock:
            rec = _active_recording
            _active_recording = None
        if rec is None:
            raise NotFoundError("No active recording")

        if rec.stream is not None:
            try:
                await asyncio.to_thread(rec.stream.stop)
                await asyncio.to_thread(rec.stream.close)
            except Exception:
                logger.warning("Error stopping audio stream", exc_info=True)

        with rec.lock:
            frames = list(rec.frames)
        if not frames:
            raise RuntimeError(
                "No audio was captured. Check that a microphone is connected and "
                "not in use by another app, then try again."
            )

        ogg_bytes = await asyncio.to_thread(_frames_to_ogg, frames, _RECORD_SAMPLE_RATE)
        # A real Vorbis capture is at least a few hundred bytes; anything tiny
        # means effectively nothing was captured.
        if len(ogg_bytes) < 200:
            raise RuntimeError(
                "No audio was captured. Check that a microphone is connected and "
                "not in use by another app, then try again."
            )

        media = await self.media_svc.upload(rec.entry_id, "recording.ogg", "audio/ogg", ogg_bytes)
        recording = VoiceRecording(
            entry_id=rec.entry_id,
            media_id=media.id,
            duration_seconds=0.0,
            audio_format="ogg",
        )
        self.db.add(recording)
        await self.db.commit()
        await self.db.refresh(recording)
        return recording

    async def get(self, recording_id: int) -> VoiceRecording:
        """Return recording metadata."""
        result = await self.db.execute(
            select(VoiceRecording).where(VoiceRecording.id == recording_id)
        )
        rec = result.scalar_one_or_none()
        if not rec:
            raise NotFoundError(f"Recording {recording_id} not found")
        return rec

    async def delete(self, recording_id: int) -> None:
        """Delete recording and associated media."""
        rec = await self.get(recording_id)
        media_id = rec.media_id
        await self.db.delete(rec)
        await self.db.flush()
        # Delete media file + record in a fresh session context
        await self.media_svc.delete(media_id)

    @staticmethod
    def _detect_format(filename: str) -> str:
        """Detect audio format from filename extension."""
        ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else "mp3"
        return ext if ext in ("mp3", "mp4", "webm", "ogg", "wav", "m4a", "opus") else "mp3"
