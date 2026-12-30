"""Parser for Diarium JSON entry exports.

Extracted from ``app.routers.entries`` so the router stays a thin transport
layer. Pure function: a Diarium entry dict in, our import-shaped dict out.
"""

from __future__ import annotations

import logging
import re
import sqlite3
import tempfile
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

from app.models.entry_event import event_kind_for_type

logger = logging.getLogger(__name__)


def parse_diarium_json_entry(item: dict[str, Any]) -> dict[str, Any]:
    """Parse a single Diarium JSON entry into our import format.

    Accepts both spellings seen in the wild: our own lowercase interchange
    shape (``date``/``text``/``heading``/``rating``/``tags``) and Diarium's
    object model, which is keyed on ``DiaryEntryId`` (.NET ticks — the same
    identity the database uses; its JSON import reads ids back with SQLite's
    ``json_each``) with ``Text``/``Heading``/``Rating``/``Tags`` capitalized.
    """
    raw_date: str = ""

    # Real Diarium shape: DiaryEntryId is the timestamp in .NET ticks.
    ticks = item.get("DiaryEntryId")
    if ticks:
        try:
            dt = datetime(1, 1, 1) + timedelta(microseconds=int(ticks) / 10)
            raw_date = dt.strftime("%Y-%m-%d")
        except (ValueError, OverflowError):
            logger.warning("Invalid DiaryEntryId ticks in JSON entry: %s", ticks)
    if not raw_date:
        # Our interchange shape: "2026-01-15T00:00:00.0000000+00:00" or YYYY-MM-DD.
        raw_date = str(item.get("date", ""))[:10]

    # Body: prefer "text"/"Text" then "html" then "content". Real Diarium
    # files capitalize (its Text column is HTML — strip tags); our interchange
    # JSON uses lowercase "text" holding plain markdown, kept verbatim.
    body = item.get("text") or item.get("content") or ""
    if not isinstance(body, str):
        body = ""
    html_body = item.get("Text") or item.get("html") or ""
    if not body and html_body:
        body = re.sub(r"<br\s*/?>", "\n", html_body)
        body = re.sub(r"</?p>", "\n", body)
        body = re.sub(r"<[^>]+>", "", body).strip()

    # Title from heading (may be HTML)
    title = item.get("heading") or item.get("Heading") or ""
    if title:
        title = re.sub(r"<[^>]+>", "", title).strip()
        if not title:
            title = None

    # Mood from rating (1-5 scale)
    mood = None
    rating = item.get("rating") or item.get("Rating")
    if rating and isinstance(rating, (int, float)):
        moods = {1: "awful", 2: "bad", 3: "meh", 4: "good", 5: "great"}
        mood = moods.get(int(rating))

    tags = item.get("tags") or item.get("Tags") or []
    if isinstance(tags, str):
        tags = [t.strip() for t in tags.split(",") if t.strip()]

    return {
        "entry_date": raw_date,
        "title": title,
        "body": body,
        "mood": mood,
        "tags": tags,
        # Diarium's own identity for this entry; absent in our interchange shape.
        "external_source": "diarium" if ticks else None,
        "external_id": str(ticks) if ticks else None,
    }


def _media_blob_loader(db_path: Path, rowid: int) -> Callable[[], bytes]:
    """Return a callable that reads one Media blob from *db_path* on demand.

    A fresh read-only connection per call keeps the parser's own connection
    (and the caller's temp file lifetime) out of the insert loop's concerns.
    """

    def load() -> bytes:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
        try:
            row = conn.execute("SELECT Data FROM Media WHERE rowid = ?", (rowid,)).fetchone()
            return row[0] if row and row[0] else b""
        finally:
            conn.close()

    return load


def parse_diarium_sqlite(source: Path | bytes) -> list[dict[str, Any]]:
    """Parse a Diarium ``.diary`` SQLite database into import dicts.

    Accepts a path to the file (the import router spools uploads to disk) or
    raw bytes (tests). Media blobs are NOT materialised here: each item
    carries a ``load`` callable that reads one blob from the file on demand,
    so a multi-gigabyte backup never sits in RAM (it crashed the process on
    real devices).

    Diarium stores ``DiaryEntryId`` as .NET ``DateTime.Ticks`` (100-nanosecond
    intervals since 0001-01-01); the offset ``621355968000000000`` converts that
    to Unix microseconds. Extracted from the entries router so the parsing is
    unit-testable and the router stays thin.

    Real Diarium backups (schema verified against the shipped 3.3.12.0 binary)
    carry more than we import — Templates are skipped; Events and Media blobs
    are imported. ``Tags.Type`` distinguishes 0 = tag, 1 = person, 2 = tracker;
    tags and persons both import as LifeSuvadi tags, and trackers import as
    tracker tags (``is_tracker``) whose per-entry reading arrives verbatim in
    ``trackers`` (Diarium's ``EntryTags.TrackingValue`` — strings of unknown
    shape, parsed at read time, never at import).
    """
    entries: list[dict[str, Any]] = []
    if isinstance(source, bytes):
        tmp = tempfile.NamedTemporaryFile(suffix=".diary", delete=False)
        tmp.write(source)
        tmp.close()
        db_path = Path(tmp.name)
    else:
        db_path = Path(source)
    owned_tmp = isinstance(source, bytes)
    # Diarium has no per-entry modified column, so the backup file's mtime is
    # the freshest signal available about the source side. Stored naive-UTC to
    # match the DateTime columns it is written into.
    backup_mtime: datetime | None = None
    if not owned_tmp:
        try:
            backup_mtime = datetime.fromtimestamp(db_path.stat().st_mtime, tz=timezone.utc).replace(
                tzinfo=None
            )
        except OSError:
            backup_mtime = None
    conn: sqlite3.Connection | None = None
    try:
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT e.DiaryEntryId, e.Heading, e.Text, e.Rating, e.Latitude, e.Longitude "
            "FROM Entries e ORDER BY e.DiaryEntryId"
        ).fetchall()
        # Tracker tags (Type=2) import too; guard both the select list and the
        # filter on the file actually carrying the columns — hand-made or very
        # old databases may predate them.
        has_tag_type = any(
            r[1] == "Type" for r in conn.execute("PRAGMA table_info(Tags)").fetchall()
        )
        has_tracking = any(
            r[1] == "TrackingValue" for r in conn.execute("PRAGMA table_info(EntryTags)").fetchall()
        )
        tag_sql = f"SELECT et.DiaryEntryId, t.Value{', t.Type' if has_tag_type else ''}{', et.TrackingValue' if has_tracking else ''} FROM EntryTags et JOIN Tags t ON et.DiaryTagId = t.DiaryTagId"
        if has_tag_type:
            # NULL Type + 0 (tag) + 1 (person) import as plain tags; 2 (tracker)
            # carries its TrackingValue; anything beyond the known enum stays
            # excluded rather than guessed.
            tag_sql += " WHERE t.Type IS NULL OR t.Type IN (0, 1, 2)"
        tag_rows = conn.execute(tag_sql).fetchall()

        # Media blobs (photos, audio, documents) — re-attached to the imported
        # entry. DiaryMediaId is a GUID we don't need; Type maps back to our
        # categories (0 image, 1 audio, 2 unknown, 3 document, 4 video).
        _MEDIA_TYPE_FROM_DIARIUM = {
            0: "image",
            1: "audio",
            2: "document",
            3: "document",
            4: "video",
        }
        media_map: dict[int, list[dict[str, Any]]] = {}
        try:
            # Metadata only — with a path source the blob comes out one at a
            # time via ``load`` so the whole backup's media never sits in
            # memory at once. Bytes callers already hold the whole file in RAM
            # (and their temp copy dies with this call), so they load eagerly.
            eager = isinstance(source, bytes)
            for mr in conn.execute(
                "SELECT rowid, DiaryEntryId, Type, Name, FileEnding, length(Data) AS Size "
                'FROM Media ORDER BY DiaryEntryId, "Index"'
            ).fetchall():
                if not mr["Size"]:
                    continue
                load = _media_blob_loader(db_path, mr["rowid"])
                media_map.setdefault(mr["DiaryEntryId"], []).append(
                    {
                        "filename": f"{mr['Name']}{mr['FileEnding'] or ''}",
                        "media_type": _MEDIA_TYPE_FROM_DIARIUM.get(
                            mr["Type"] if mr["Type"] is not None else 3, "document"
                        ),
                        "data": load() if eager else None,
                        "load": None if eager else load,
                    }
                )
        except sqlite3.OperationalError:
            logger.info("No Media table in .diary file — importing text only")
        entry_tags_map: dict[int, list[str]] = {}
        entry_trackers_map: dict[int, list[dict[str, Any]]] = {}
        for tr in tag_rows:
            is_tracker = has_tag_type and tr["Type"] == 2
            if is_tracker:
                entry_trackers_map.setdefault(tr["DiaryEntryId"], []).append(
                    {
                        "name": tr["Value"],
                        # Tracked verbatim (None → no reading that day).
                        "value": tr["TrackingValue"] if has_tracking else None,
                    }
                )
            else:
                entry_tags_map.setdefault(tr["DiaryEntryId"], []).append(tr["Value"])

        # Events — per-entry typed records. Only Type=0 (weather) is verified
        # (docs/diarium-format-analysis.md §3.5); unknown Types survive as
        # kind="unknown:<n>" so nothing is dropped. Counts are logged per type
        # so a backup heavy in an unverified type is visible in the import log.
        events_map: dict[int, list[dict[str, Any]]] = {}
        try:
            type_counts: Counter[int] = Counter()
            for er in conn.execute(
                "SELECT DiaryEntryId, Type, Content, Tag FROM Events"
            ).fetchall():
                type_counts[er["Type"]] += 1
                events_map.setdefault(er["DiaryEntryId"], []).append(
                    {
                        "kind": event_kind_for_type(er["Type"]),
                        "content": er["Content"],
                        "label": er["Tag"],
                    }
                )
            for t, n in sorted(type_counts.items(), key=lambda kv: str(kv[0])):
                logger.info("Diarium import: %d Events row(s) of Type=%s", n, t)
        except sqlite3.OperationalError:
            logger.info("No Events table in .diary file — importing without events")

        for row in rows:
            ticks = row["DiaryEntryId"]
            try:
                us = (ticks - 621355968000000000) / 10
                entry_date_str = datetime.fromtimestamp(us / 1_000_000, tz=timezone.utc).strftime(
                    "%Y-%m-%d"
                )
            except Exception:
                logger.warning("Failed to parse Diarium date (ticks=%s)", ticks)
                continue

            heading = re.sub(r"<[^>]+>", "", row["Heading"] or "").strip() or None
            body_text = row["Text"] or ""
            if body_text:
                body_text = re.sub(r"<br\s*/?>", "\n", body_text)
                body_text = re.sub(r"</?p>", "\n", body_text)
                body_text = re.sub(r"<[^>]+>", "", body_text).strip()

            if heading == "Today's Summary":
                # Diarium's auto-generated placeholder — never content.
                heading = None
            if not body_text and not media_map.get(row["DiaryEntryId"]) and not heading:
                # Photo-only entries (empty text) survive via their media; a
                # truly empty, unheaded entry is noise. A real heading
                # (anniversary, event) is content even with an empty body.
                continue

            mood_val = None
            rating = row["Rating"]
            if rating and isinstance(rating, (int, float)) and 1 <= int(rating) <= 5:
                mood_val = {1: "awful", 2: "bad", 3: "meh", 4: "good", 5: "great"}.get(int(rating))

            entries.append(
                {
                    "entry_date": entry_date_str,
                    "title": heading,
                    "body": body_text,
                    "mood": mood_val,
                    "tags": entry_tags_map.get(row["DiaryEntryId"], []),
                    "trackers": entry_trackers_map.get(row["DiaryEntryId"], []),
                    "latitude": row["Latitude"] if row["Latitude"] else None,
                    "longitude": row["Longitude"] if row["Longitude"] else None,
                    "media": media_map.get(row["DiaryEntryId"], []),
                    "events": events_map.get(row["DiaryEntryId"], []),
                    # The entry's own identity, preserved verbatim so a later
                    # import of a newer backup updates this row instead of
                    # appending a copy of it.
                    "external_source": "diarium",
                    "external_id": str(row["DiaryEntryId"]),
                    # Diarium drops the column that would say "modified"; the
                    # backup file's mtime is the only freshness signal it has.
                    "external_updated_at": backup_mtime,
                }
            )
    finally:
        if conn is not None:
            conn.close()
        if owned_tmp:
            db_path.unlink(missing_ok=True)
    return entries
