# -*- mode: python ; coding: utf-8 -*-
"""
PyInstaller spec for the LifeSuvadi FastAPI backend.

Build: cd desktop && make build-backend
Output: dist/lifelogr-backend/ (one-directory build: a small launcher plus
``_internal/``). The desktop deb ships this tree as a Tauri resource and
Tauri's ``externalBin`` is ``scripts/lifelogr-backend.sh``, which starts it —
see the launcher for why it is not a single file.
"""

import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules, collect_dynamic_libs, collect_data_files

# Project root (two levels up from this file)
ROOT = Path(SPECPATH).resolve().parent.parent

# Auto-discover all app.* submodules — future-proof against additions
_app_hiddenimports = collect_submodules('app')

# Audio capture — sounddevice (cffi binding to the system libportaudio2) for
# microphone capture. Ogg/Vorbis encoding calls the system libsndfile1 through
# ctypes (app/services/sndfile.py), so neither soundfile nor numpy is bundled.
# Audio notes are recorded in the backend (the webview's MediaRecorder is
# unreliable in the packaged WebKit2GTK build). The transcription/STT stack
# (faster-whisper + CTranslate2/onnxruntime/tokenizers + the model bundle) was
# removed when transcription was dropped.
_sounddevice_submodules = collect_submodules('sounddevice')
_sounddevice_binaries = collect_dynamic_libs('sounddevice')
_sounddevice_datas = collect_data_files('sounddevice')

# Image handling + OCR — Pillow (webp compression/thumbnails + OCR image input)
# and pytesseract. collect_submodules pulls the whole PIL package (plugins
# register themselves in PIL/__init__._plugins); the *diet* is done via the
# excludes block below, which prunes every format plugin the backend cannot
# receive. Pillow's init() swallows the per-plugin ImportError, so excluded
# plugins just never register and those formats report UnidentifiedImageError.
_pil_submodules = collect_submodules('PIL')
_pil_binaries = collect_dynamic_libs('PIL')

# certifi (with its cacert.pem data file) — httpx loads its CA bundle from
# certifi, so every outbound HTTPS call (cloud backup, weather, cloud AI)
# needs it in the frozen build or the TLS handshake fails.
import os as _os
_certifi_submodules = collect_submodules('certifi')
import certifi as _certifi_mod
_certifi_data = [(_os.path.join(_os.path.dirname(_certifi_mod.__file__), 'cacert.pem'), 'certifi')]

# pysqlite3-binary ships its own libsqlite3 and C extension — include both
# so frozen Linux builds use a known-good sqlite3 (the qualified-column fix).
# It's Linux-only (no Windows/macOS wheels), so collection is guarded by
# import: where pysqlite3 is absent, app/main.py falls back to stdlib sqlite3
# and we bundle nothing here. Paths are resolved from the installed package
# (not a hardcoded Linux venv path) so this works on any platform.
import glob as _glob
_pysqlite3_binaries = []
_pysqlite3_hiddenimports = []
try:
    import pysqlite3 as _pysqlite3_mod
    _pkg = _os.path.dirname(_pysqlite3_mod.__file__)
    # Compiled extension: _sqlite3.<ext> (.so on Linux, .pyd on Windows).
    for _ext in _glob.glob(_os.path.join(_pkg, '_sqlite3.*')):
        _pysqlite3_binaries.append((_ext, 'pysqlite3'))
    # Vendored libsqlite3 lives in a sibling .libs dir (hash in the name).
    for _lib in _glob.glob(_os.path.join(_pkg, '..', 'pysqlite3_binary.libs', 'libsqlite3*')):
        _pysqlite3_binaries.append((_lib, 'pysqlite3_binary.libs'))
    _pysqlite3_hiddenimports.append('pysqlite3')
except ImportError:
    pass  # pysqlite3 not installed (Windows/macOS) — stdlib sqlite3 fallback

a = Analysis(
    [str(ROOT / 'backend' / 'app' / 'main.py')],
    pathex=[str(ROOT / 'backend')],
    binaries=[
        *_pysqlite3_binaries,
        *_sounddevice_binaries,
        *_pil_binaries,
    ],
    datas=[
        (str(ROOT / 'backend' / 'app'), 'app'),
        # certifi CA bundle — required for httpx HTTPS in the frozen build.
        *_certifi_data,
        # sounddevice's data files (PortAudio itself comes from the OS).
        *_sounddevice_datas,
    ],
    hiddenimports=[
        # Auto-discovered app modules
        *_app_hiddenimports,
        # Uvicorn (ASGI server)
        'uvicorn.logging',
        'uvicorn.loops',
        'uvicorn.loops.auto',
        'uvicorn.protocols',
        'uvicorn.protocols.http',
        'uvicorn.protocols.http.auto',
        'uvicorn.protocols.websockets',
        'uvicorn.protocols.websockets.auto',
        'uvicorn.lifespan',
        'uvicorn.lifespan.on',
        # Third-party
        'aiosqlite',
        'httpx',
        'apscheduler',
        'apscheduler.schedulers',
        'apscheduler.schedulers.asyncio',
        'apscheduler.triggers',
        'apscheduler.triggers.cron',
        'sqlalchemy.ext.asyncio',
        'sqlalchemy.orm',
        'fpdf',
        # pysqlite3 — bundles a reliable sqlite3 with FTS5 (Linux only)
        *_pysqlite3_hiddenimports,
        'certifi',
        *_certifi_submodules,
        # Audio capture — sounddevice (mic capture) + cffi (its C binding)
        'sounddevice',
        *_sounddevice_submodules,
        'cffi',
        # Image + OCR — Pillow (webp compression + OCR image input) + pytesseract
        'PIL',
        *_pil_submodules,
        'pytesseract',
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        # Heavy optional deps NOT needed — excluded for size.
        'weasyprint',
        'mega',
        'torch',
        'scipy',
        'matplotlib',
        # Dev tooling leaking in from the build venv (the sidecar is built
        # with `uv run`, i.e. WITH the dev group installed). None of it runs
        # at runtime — it is only reachable through optional import edges:
        #   pydantic.mypy / pydantic.v1.mypy  → mypy (+ ast_serialize, librt)
        #   anyio's pytest plugin, numpy._pytesttester (lazy) → pytest
        #   _pytest / httpx CLI (httpx._main) → pygments
        #   PyInstaller's setuptools runtime hook → setuptools + vendored deps
        'mypy',
        'mypyc',
        'ast_serialize',
        'librt',
        'pydantic.mypy',
        'pydantic.v1.mypy',
        'pytest',
        '_pytest',
        'py',
        'pluggy',
        'iniconfig',
        'pytest_asyncio',
        'pytest_cov',
        'coverage',
        'respx',
        'pygments',
        'httpx._main',
        'setuptools',
        'pkg_resources',
        '_distutils_hack',
        'wheel',
        'PyInstaller',
        'ruff',
        # PyYAML — nothing imports it (export_service writes front-matter by
        # hand); uvicorn/pydantic-settings only touch it optionally.
        'yaml',
        '_yaml',
        # numpy/soundfile are gone (voice notes are numpy-free; libsndfile is
        # called via ctypes) — excluded so an optional import edge (fpdf's
        # image_parsing, a dev-venv leftover) can never pull them back in.
        'numpy',
        'soundfile',
        '_soundfile',
        '_soundfile_data',
        # PIL plugin diet (LW-1.2) — keep ONLY the formats the backend can
        # actually receive: media_service._CONVERTIBLE_IMAGE_TYPES accepts
        # PNG/JPEG/WebP/BMP/TIFF (all converted to WebP on import), plus GIF
        # (a common image/* upload that only needs a thumbnail) and MPO
        # (JPEG's multi-picture sibling, handled by the same codec). WebP
        # save and JPEG/PNG/WebP/BMP/TIFF/GIF decode cover media_service
        # thumbs, the WebP convert path, and ocr_service's image input.
        # Everything else in PIL/__init__._plugins is excluded; PIL.Image.init()
        # swallows the per-plugin ImportError, so this degrades to
        # UnidentifiedImageError for the dropped formats. Also drop the
        # font/colour-management stacks — nothing draws text or converts ICC —
        # which keeps the bundled freetype/littlecms native libs out of the
        # exe. (PyInstaller's own hook-PIL.Image force-collects all
        # *ImagePlugin modules, but Analysis excludes win over hook
        # hiddenimports, so these are the single source of truth.)
        'PIL.AvifImagePlugin',
        'PIL.BlpImagePlugin',
        'PIL.BufrStubImagePlugin',
        'PIL.CurImagePlugin',
        'PIL.DcxImagePlugin',
        'PIL.DdsImagePlugin',
        'PIL.EpsImagePlugin',
        'PIL.FitsImagePlugin',
        'PIL.FliImagePlugin',
        'PIL.FpxImagePlugin',
        'PIL.FtexImagePlugin',
        'PIL.GbrImagePlugin',
        'PIL.GribStubImagePlugin',
        'PIL.Hdf5StubImagePlugin',
        'PIL.IcnsImagePlugin',
        'PIL.IcoImagePlugin',
        'PIL.ImImagePlugin',
        'PIL.ImtImagePlugin',
        'PIL.IptcImagePlugin',
        'PIL.Jpeg2KImagePlugin',
        'PIL.McIdasImagePlugin',
        'PIL.MicImagePlugin',
        'PIL.MpegImagePlugin',
        'PIL.MspImagePlugin',
        'PIL.PalmImagePlugin',
        'PIL.PcdImagePlugin',
        'PIL.PcxImagePlugin',
        'PIL.PdfImagePlugin',
        'PIL.PixarImagePlugin',
        'PIL.PpmImagePlugin',
        'PIL.PsdImagePlugin',
        'PIL.QoiImagePlugin',
        'PIL.SgiImagePlugin',
        'PIL.SpiderImagePlugin',
        'PIL.SunImagePlugin',
        'PIL.TgaImagePlugin',
        'PIL.WmfImagePlugin',
        'PIL.XbmImagePlugin',
        'PIL.XpmImagePlugin',
        'PIL.XVThumbImagePlugin',
        'PIL.ImageCms',
        'PIL.ImageFont',
        'PIL.ImageShow',
        'PIL.ImageGrab',
        # Unused Python stdlib — strip for size
        'tkinter',
        # 'unittest' kept — required by fpdf (unittest.mock)
        'test',
        'tests',
        'xmlrpc',
        'pydoc',
        'doctest',
        'distutils',
        'lib2to3',
        'curses',
        'tty',
        'webbrowser',
        'antigravity',
        'this',
        # No email stack anymore (email_protocol/aiosmtplib are gone), so
        # imaplib is dead weight. smtplib STAYS: logging.handlers imports it
        # at module top level.
        'imaplib',
        'nntplib',
        'poplib',
        'telnetlib',
        'ftplib',
        'winsound',
    ],
    noarchive=False,
)

pyz = PYZ(a.pure)

# One-directory build. The one-file build unpacked 76–90 MB into /tmp on
# every launch — RAM-backed where /tmp is tmpfs — and kept the unpacked
# libraries' pages in memory for the whole session. Installed as files, the
# same pages are ordinary, evictable page cache and nothing is written at
# start-up.
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='lifelogr-backend',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=sys.platform != 'win32',  # Hide cmd window on Windows
    argv_emulation=False,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=True,
    upx=False,
    name='lifelogr-backend',
)
