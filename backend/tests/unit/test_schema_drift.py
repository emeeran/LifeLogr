"""Mobile-store schema drift check (plan §8, PR #28 review).

``docs/schema/mobile-store.sql`` is the phone's canonical schema and is
``include_str!``-ed by the Rust core — this test mechanically enforces the
"single source of truth" rule: every entity in ``_SYNC_TABLES`` must have a
table in the SQL with the desktop model's columns (plus the mobile-only
identity columns). The reverse direction (SQL tables not in the registry)
is allowed — the store carries mobile-only state (drafts, outbox, sync
bookkeeping). Without this check, the exact drift the Phase B core caught
(``entries.word_count`` missing) could return silently.
"""

from __future__ import annotations

import re
from pathlib import Path

from sqlalchemy import inspect

import app.models  # noqa: F401 — registers every ORM model in Base.metadata
from app.services.sync_service import _SYNC_TABLES, DESKTOP_ONLY_COLUMNS

# Mobile-only columns the phone adds to every synced entity: the sync
# identity (uuid/remote_id), the LWW stamps, and the phone's thumbnail
# cache state on media.
_MOBILE_ONLY_COLUMNS = {"uuid", "remote_id", "field_groups", "thumb_state"}

# Desktop columns that exist in the TABLE but not the ORM mapping (added by
# the boot migration; the raw-pull tables). The phone mirrors the table.
_ORM_UNMAPPED_COLUMNS: dict[str, set[str]] = {"note_tags": {"updated_at"}}

_SCHEMA = Path(__file__).resolve().parents[3] / "docs" / "schema" / "mobile-store.sql"

_TABLE_RE = re.compile(r"CREATE TABLE IF NOT EXISTS (\w+)\s*\((.*?)\n\);", re.DOTALL)
_COLUMN_RE = re.compile(r"^\s*([a-z_][a-z0-9_]*)\s+(?:INTEGER|TEXT|REAL)", re.MULTILINE)


def _sql_tables() -> dict[str, set[str]]:
    sql = _SCHEMA.read_text()
    tables: dict[str, set[str]] = {}
    for match in _TABLE_RE.finditer(sql):
        name, body = match.group(1), match.group(2)
        tables[name] = set(_COLUMN_RE.findall(body))
    return tables


def test_every_synced_entity_exists_in_the_mobile_schema() -> None:
    sql_tables = _sql_tables()
    for entity in _SYNC_TABLES:
        assert entity in sql_tables, (
            f"`{entity}` is a synced entity (_SYNC_TABLES) but has no table in "
            "docs/schema/mobile-store.sql — the phone store cannot hold it"
        )


def test_synced_entity_columns_cover_the_desktop_model() -> None:
    sql_tables = _sql_tables()
    for entity, model in _SYNC_TABLES.items():
        model_columns = {c.name for c in inspect(model).columns} - DESKTOP_ONLY_COLUMNS
        sql_columns = sql_tables[entity]
        missing = model_columns - sql_columns
        assert not missing, (
            f"docs/schema/mobile-store.sql table `{entity}` is missing desktop "
            f"columns {sorted(missing)} — the phone store cannot mirror them"
        )
        extra = (
            sql_columns
            - model_columns
            - _MOBILE_ONLY_COLUMNS
            - _ORM_UNMAPPED_COLUMNS.get(entity, set())
        )
        assert not extra, (
            f"docs/schema/mobile-store.sql table `{entity}` has columns "
            f"{sorted(extra)} unknown to the desktop model — drift or a typo"
        )


def test_mobile_only_identity_columns_present() -> None:
    sql_tables = _sql_tables()
    for entity in _SYNC_TABLES:
        if entity in ("entry_tags", "note_tags"):
            # Composite junctions: uuid + remote_id (field_groups N/A).
            assert {"uuid"} <= sql_tables[entity], entity
            continue
        assert {"uuid", "remote_id"} <= sql_tables[entity], (
            f"`{entity}` lacks the mobile identity columns (uuid/remote_id)"
        )
