"""``app.models`` must register every table on its own — EntryEvent regression.

The package's whole purpose (its docstring) is that importing *just*
``app.models`` registers every ORM class in ``Base.metadata`` before
``create_all`` / the inline index migrations run. ``EntryEvent`` was missing:
the ``entry_events`` table only registered because ``importers.diarium``
imported it transitively, so a minimal import set crashed ``init_db`` at the
``ix_entry_events_entry_id`` CREATE INDEX with "no such table: main.entry_events".

The subprocess below reproduces exactly that minimal import set: nothing but
``app.models`` is imported, then create_all + the migration DDL run.
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parents[2]

# create_all + the exact DDL _INDEX_MIGRATIONS applies to entry_events.
_SUBPROCESS_CODE = """
import asyncio
import os
import tempfile

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

import app.models  # the *only* app import — no routers, no services
from app.core.database import Base


async def main() -> None:
    tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    tmp.close()
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp.name}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        tables = [
            row[0]
            for row in (
                await conn.exec_driver_sql(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                )
            ).fetchall()
        ]
        # The boot migration that used to crash on a minimal import set.
        await conn.execute(
            text("CREATE INDEX IF NOT EXISTS ix_entry_events_entry_id ON entry_events (entry_id)")
        )
    await engine.dispose()
    os.unlink(tmp.name)
    print("TABLES:" + ",".join(sorted(tables)))


asyncio.run(main())
"""


def test_entry_events_registered_by_package_import_alone() -> None:
    env = dict(os.environ)
    env["APP_ENV"] = "test"
    # Pin the data dir like tests/conftest.py does, so the subprocess's
    # settings never touch a real (or the user's) data location.
    tmp_data = tempfile.mkdtemp(prefix="lifelogr-models-test-")
    env["LIFELOGR_DATA_DIR"] = tmp_data
    env["DATA_DIR"] = tmp_data

    result = subprocess.run(
        [sys.executable, "-c", _SUBPROCESS_CODE],
        capture_output=True,
        text=True,
        cwd=str(_BACKEND_DIR),
        env=env,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr
    tables = dict(line.split(":", 1) for line in result.stdout.splitlines())["TABLES"]
    assert "entry_events" in tables.split(",")


def test_entry_event_is_exported() -> None:
    """The package exposes EntryEvent like every other model (import + __all__)."""
    import app.models
    from app.core.database import Base

    assert "entry_events" == app.models.EntryEvent.__tablename__
    assert "EntryEvent" in app.models.__all__
    assert "entry_events" in Base.metadata.tables
