"""Unit tests for the voice-capture audio conditioning (mic pickup quality).

The pipeline is numpy-free (stdlib ``array('f')`` + system libsndfile), so the
fixtures build their signals with ``math`` too.
"""

from __future__ import annotations

import math
import random
import time
from array import array

import pytest

from app.services.recording_service import _MAX_GAIN, _condition_audio, _frames_to_ogg
from app.services.sndfile import decode_mono

_RATE = 44100


def _sine(seconds: float, freq: float, peak: float, offset: float = 0.0) -> array[float]:
    n = int(seconds * _RATE)
    return array("f", (offset + peak * math.sin(2 * math.pi * freq * i / _RATE) for i in range(n)))


def _voice_like(seconds: float, freq: float, peak: float) -> array[float]:
    """A tone with a speech-like 2 Hz amplitude envelope."""
    n = int(seconds * _RATE)
    return array(
        "f",
        (
            peak
            * (0.5 + 0.5 * math.sin(2 * math.pi * 2.0 * i / _RATE))
            * math.sin(2 * math.pi * freq * i / _RATE)
            for i in range(n)
        ),
    )


def _rms(a: array[float]) -> float:
    return math.sqrt(math.fsum(v * v for v in a) / len(a))


def _peak(a: array[float]) -> float:
    return max(abs(v) for v in a)


def test_quiet_capture_is_brought_up_to_speech_level() -> None:
    """A quiet mic (peak 0.02) is amplified (gain-capped), not left quiet."""
    quiet = _voice_like(4.0, 220.0, 0.02)
    out = _condition_audio(quiet, _RATE)
    # Gain caps at _MAX_GAIN, so RMS lands at rms_in * _MAX_GAIN.
    assert _rms(out) == pytest.approx(_rms(quiet) * _MAX_GAIN, rel=0.3)
    assert _peak(out) <= 1.0
    assert _peak(out) > _peak(quiet)


def test_gain_is_capped_so_noise_floor_stays_noise() -> None:
    """Near-silence must not be amplified by more than _MAX_GAIN."""
    rng = random.Random(7)
    noise = array("f", (rng.gauss(0.0, 1e-4) for _ in range(_RATE)))
    out = _condition_audio(noise, _RATE)
    assert _rms(out) / max(_rms(noise), 1e-12) <= _MAX_GAIN + 0.1


def test_loud_capture_is_unchanged() -> None:
    """A healthy signal gets no gain (and no pumping) — peak stays ≤ 1."""
    loud = _voice_like(4.0, 220.0, 0.5)
    out = _condition_audio(loud, _RATE)
    assert _peak(out) <= 1.0
    assert _rms(out) == pytest.approx(_rms(loud), rel=0.25)


def test_silence_stays_silence() -> None:
    """Digital zero must not explode (division guards) — stays ~zero."""
    out = _condition_audio(array("f", bytes(4 * _RATE)), _RATE)
    assert _peak(out) < 1e-9


def test_empty_capture_passes_through() -> None:
    assert len(_condition_audio(array("f"), _RATE)) == 0


def test_highpass_removes_dc_and_rumble() -> None:
    """A DC offset + 40 Hz rumble under the cutoff is mostly filtered out."""
    voice = _sine(1.0, 220.0, 0.3)
    rumble = _sine(1.0, 40.0, 0.3, offset=0.2)
    dirty = array("f", (v + r for v, r in zip(voice, rumble, strict=True)))
    out = _condition_audio(dirty, _RATE)
    # Settled half: DC gone, rumble attenuated, the voice tone kept.
    tail = out[len(out) // 2 :]
    assert abs(math.fsum(tail) / len(tail)) < 0.02
    assert _rms(tail) < _rms(dirty)
    assert _rms(tail) > 0.8 * _rms(voice)


def test_conditioning_a_minute_stays_fast() -> None:
    """Pure-Python conditioning must stay well under stop-button latency
    budgets: one minute of full-rate audio in a few seconds at most."""
    minute = _voice_like(60.0, 220.0, 0.02)
    start = time.perf_counter()
    _condition_audio(minute, _RATE)
    assert time.perf_counter() - start < 5.0


def test_conditioned_audio_encodes_to_valid_ogg() -> None:
    """End-to-end: raw float32 frames encode to a decodable Ogg/Vorbis payload."""
    quiet = _voice_like(4.0, 220.0, 0.02)
    frames = [quiet[:_RATE].tobytes(), quiet[_RATE:].tobytes()]  # chunked like the stream
    ogg = _frames_to_ogg(frames, _RATE)
    assert ogg[:4] == b"OggS"
    audio, rate = decode_mono(ogg)
    assert rate == _RATE
    assert len(audio) == pytest.approx(len(quiet), rel=0.01)
    # Gain is capped at _MAX_GAIN for this very quiet input.
    assert _rms(audio) == pytest.approx(_rms(quiet) * _MAX_GAIN, rel=0.3)
