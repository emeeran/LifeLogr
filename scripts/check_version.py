#!/usr/bin/env python3
"""Assert the app version is consistent across all seven source-of-truth files.

LifeSuvadi's version is duplicated in seven places (see ``make bump``); a manual
edit to any one drifts silently and ships a mismatched bundle. This script
extracts each and exits non-zero if they disagree, so CI catches the drift
before release. Run locally with ``make check-version``.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _pyproject_version() -> str:
    text = (ROOT / "backend" / "pyproject.toml").read_text()
    m = re.search(r'^version\s*=\s*"([^"]+)"', text, re.MULTILINE)
    if not m:
        raise RuntimeError("Could not find version in backend/pyproject.toml")
    return m.group(1)


def _config_version() -> str:
    text = (ROOT / "backend" / "app" / "core" / "config.py").read_text()
    m = re.search(r'APP_VERSION:\s*str\s*=\s*"([^"]+)"', text)
    if not m:
        raise RuntimeError("Could not find APP_VERSION in backend/app/core/config.py")
    return m.group(1)


def _cargo_version() -> str:
    text = (ROOT / "desktop" / "src-tauri" / "Cargo.toml").read_text()
    m = re.search(r'^version\s*=\s*"([^"]+)"', text, re.MULTILINE)
    if not m:
        raise RuntimeError("Could not find version in desktop/src-tauri/Cargo.toml")
    return m.group(1)


def _tauri_conf_version() -> str:
    data = json.loads((ROOT / "desktop" / "src-tauri" / "tauri.conf.json").read_text())
    if "version" not in data:
        raise RuntimeError("Could not find version in desktop/src-tauri/tauri.conf.json")
    return str(data["version"])


def _mobile_cargo_version() -> str:
    text = (ROOT / "mobile" / "src-tauri" / "Cargo.toml").read_text()
    m = re.search(r'^version\s*=\s*"([^"]+)"', text, re.MULTILINE)
    if not m:
        raise RuntimeError("Could not find version in mobile/src-tauri/Cargo.toml")
    return m.group(1)


def _mobile_tauri_conf_version() -> str:
    data = json.loads((ROOT / "mobile" / "src-tauri" / "tauri.conf.json").read_text())
    if "version" not in data:
        raise RuntimeError("Could not find version in mobile/src-tauri/tauri.conf.json")
    return str(data["version"])


def _mobile_lock_version() -> str:
    """The lockfile's entry for the mobile workspace crate (derived, not a source).

    ``make bump`` refreshes it via ``cargo update``; checking it here means a
    half-finished bump (files rewritten, lock stale) can still fail the gate.
    """
    text = (ROOT / "mobile" / "Cargo.lock").read_text()
    m = re.search(r'name\s*=\s*"lifelogr-mobile"\s*\nversion\s*=\s*"([^"]+)"', text)
    if not m:
        raise RuntimeError("Could not find lifelogr-mobile entry in mobile/Cargo.lock")
    return m.group(1)


def _frontend_version() -> str:
    data = json.loads((ROOT / "frontend" / "package.json").read_text())
    if "version" not in data:
        raise RuntimeError("Could not find version in frontend/package.json")
    return str(data["version"])


def main() -> int:
    sources = {
        "backend/pyproject.toml": _pyproject_version(),
        "backend/app/core/config.py": _config_version(),
        "desktop/src-tauri/Cargo.toml": _cargo_version(),
        "desktop/src-tauri/tauri.conf.json": _tauri_conf_version(),
        "frontend/package.json": _frontend_version(),
        "mobile/src-tauri/Cargo.toml": _mobile_cargo_version(),
        "mobile/src-tauri/tauri.conf.json": _mobile_tauri_conf_version(),
    }
    print("Version sources:")
    for name, value in sources.items():
        print(f"  {name}: {value}")
    versions = set(sources.values())
    release = next(iter(versions)) if len(versions) == 1 else None
    lock_version = _mobile_lock_version()
    if release is None or lock_version != release:
        print(
            "\n✘ Version drift detected — run `make bump V=<version>` to sync "
            "all seven sources (and refresh mobile/Cargo.lock).",
            file=sys.stderr,
        )
        print(f"  mobile/Cargo.lock (lifelogr-mobile): {lock_version}", file=sys.stderr)
        return 1
    print(f"\nAll seven sources agree: {release}")
    print(f"mobile/Cargo.lock entry matches: {lock_version}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
