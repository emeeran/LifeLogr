"""Minimal ctypes binding to the system libsndfile (Ogg/Vorbis encode + decode).

Replaces the ``soundfile`` package, which hard-imports numpy at module load —
numpy was the single largest dependency of the frozen sidecar and nothing
else needs it. Only the handful of libsndfile calls the voice-note path uses
are bound here. The library comes from the OS (``libsndfile1``, a .deb
dependency and a PipeWire dependency on stock Ubuntu), the same way PortAudio
does for ``sounddevice``.
"""

from __future__ import annotations

import ctypes
import ctypes.util
import functools
import tempfile
from array import array
from pathlib import Path

_SFM_READ = 0x10
_SFM_WRITE = 0x20
_SF_FORMAT_OGG = 0x200000
_SF_FORMAT_VORBIS = 0x0060


class _SFInfo(ctypes.Structure):
    _fields_ = [
        ("frames", ctypes.c_int64),
        ("samplerate", ctypes.c_int),
        ("channels", ctypes.c_int),
        ("format", ctypes.c_int),
        ("sections", ctypes.c_int),
        ("seekable", ctypes.c_int),
    ]


class SndfileError(RuntimeError):
    """libsndfile is missing or rejected an open/write."""


@functools.cache
def _lib() -> ctypes.CDLL:
    name = ctypes.util.find_library("sndfile") or "libsndfile.so.1"
    try:
        lib = ctypes.CDLL(name)
    except OSError as exc:
        raise SndfileError(
            "libsndfile is not installed (Ubuntu: sudo apt install libsndfile1)"
        ) from exc
    lib.sf_open.restype = ctypes.c_void_p
    lib.sf_open.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.POINTER(_SFInfo)]
    lib.sf_writef_float.restype = ctypes.c_int64
    lib.sf_writef_float.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int64]
    lib.sf_readf_float.restype = ctypes.c_int64
    lib.sf_readf_float.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int64]
    lib.sf_close.restype = ctypes.c_int
    lib.sf_close.argtypes = [ctypes.c_void_p]
    lib.sf_strerror.restype = ctypes.c_char_p
    lib.sf_strerror.argtypes = [ctypes.c_void_p]
    return lib


def _open(path: Path, mode: int, info: _SFInfo) -> int:
    lib = _lib()
    handle = lib.sf_open(str(path).encode(), mode, ctypes.byref(info))
    if not handle:
        raise SndfileError(f"libsndfile open failed: {lib.sf_strerror(None).decode()}")
    return int(handle)


def encode_ogg_vorbis(samples: array[float], rate: int) -> bytes:
    """Encode mono float32 *samples* (``array('f')``) as Ogg/Vorbis bytes."""
    lib = _lib()
    with tempfile.TemporaryDirectory(prefix="lifelogr-ogg-") as tmp:
        path = Path(tmp) / "out.ogg"
        info = _SFInfo(samplerate=rate, channels=1, format=_SF_FORMAT_OGG | _SF_FORMAT_VORBIS)
        handle = _open(path, _SFM_WRITE, info)
        try:
            if samples:
                address, count = samples.buffer_info()
                written = lib.sf_writef_float(handle, address, count)
                if written != count:
                    raise SndfileError(f"libsndfile wrote {written} of {count} frames")
        finally:
            lib.sf_close(handle)
        return path.read_bytes()


def decode_mono(data: bytes) -> tuple[array[float], int]:
    """Decode an audio file's first channel to ``(array('f'), samplerate)``."""
    lib = _lib()
    with tempfile.TemporaryDirectory(prefix="lifelogr-ogg-") as tmp:
        path = Path(tmp) / "in"
        path.write_bytes(data)
        info = _SFInfo()
        handle = _open(path, _SFM_READ, info)
        try:
            channels = max(info.channels, 1)
            buf = array("f", bytes(4 * info.frames * channels))
            address, _ = buf.buffer_info()
            got = lib.sf_readf_float(handle, address, info.frames)
        finally:
            lib.sf_close(handle)
        return array("f", buf[: got * channels : channels]), info.samplerate
