"""Unit tests for scripts/check_version.py.

The mobile app joined the version sync late (it was stuck at 0.21.2 through
two bumps), so the checker's mobile extraction and drift detection are the
regression surface these tests pin: every one of the seven sources must be
read, a drift in any one (or a stale mobile lockfile entry from a half-done
bump) must fail the gate, and an in-sync tree must pass.

The checker resolves the repo root from its own path, so each test stages a
minimal copy of the version files plus the script in a tmp dir and runs it
as a subprocess — no fixture state can leak between runs.
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPT = REPO_ROOT / "scripts" / "check_version.py"

VERSION = "1.2.3"

# (path under the fake repo, content) for the seven version sources.
FILE_TEMPLATES = {
    "backend/pyproject.toml": '[project]\nversion = "{v}"\n',
    "backend/app/core/config.py": 'APP_VERSION: str = "{v}"\n',
    "desktop/src-tauri/Cargo.toml": '[package]\nversion = "{v}"\n',
    "desktop/src-tauri/tauri.conf.json": '{{"version": "{v}"}}\n',
    "frontend/package.json": '{{"version": "{v}"}}\n',
    "mobile/src-tauri/Cargo.toml": '[package]\nversion = "{v}"\n',
    "mobile/src-tauri/tauri.conf.json": '{{"version": "{v}"}}\n',
}

LOCK_TEMPLATE = '[[package]]\nname = "lifelogr-mobile"\nversion = "{v}"\n'


def _stage_repo(tmp_path: Path, version: str, drift: dict[str, str] | None = None) -> Path:
    """Build a minimal repo tree the checker can run against."""
    root = tmp_path / "repo"
    (root / "scripts").mkdir(parents=True)
    shutil.copy2(SCRIPT, root / "scripts" / "check_version.py")
    for rel, template in FILE_TEMPLATES.items():
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        v = (drift or {}).get(rel, version)
        path.write_text(template.format(v=v))
    (root / "mobile").mkdir(exist_ok=True)
    lock_v = (drift or {}).get("mobile/Cargo.lock", version)
    (root / "mobile" / "Cargo.lock").write_text(LOCK_TEMPLATE.format(v=lock_v))
    return root


def _run(root: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(root / "scripts" / "check_version.py")],
        capture_output=True,
        text=True,
    )


def test_in_sync_repo_passes_and_lists_mobile_sources(tmp_path: Path) -> None:
    root = _stage_repo(tmp_path, VERSION)
    result = _run(root)
    assert result.returncode == 0, result.stderr
    assert "mobile/src-tauri/Cargo.toml: 1.2.3" in result.stdout
    assert "mobile/src-tauri/tauri.conf.json: 1.2.3" in result.stdout
    assert "mobile/Cargo.lock entry matches: 1.2.3" in result.stdout


@pytest.mark.parametrize("rel", sorted(FILE_TEMPLATES))
def test_drift_in_any_source_fails(tmp_path: Path, rel: str) -> None:
    root = _stage_repo(tmp_path, VERSION, drift={rel: "0.0.1"})
    result = _run(root)
    assert result.returncode == 1, result.stdout
    assert "Version drift detected" in result.stderr


def test_stale_mobile_lock_entry_fails(tmp_path: Path) -> None:
    # A half-finished bump: the files moved but `cargo update` never ran.
    root = _stage_repo(tmp_path, VERSION, drift={"mobile/Cargo.lock": "0.21.2"})
    result = _run(root)
    assert result.returncode == 1, result.stdout
    assert "mobile/Cargo.lock" in result.stderr
