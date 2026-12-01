"""Journal entry import pipeline.

Moved out of ``app.routers.entries`` so the router stays a thin transport
layer: format sniffing/parsing of uploaded files (``parse_import_file``), the
JSON and file insert loops (``run_json_entry_import`` / ``run_entry_import``)
with merge-mode reconciliation, and media/event attachment for imported rows.
Behaviour is unchanged — this is a move, not a rewrite.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import uuid
import zipfile
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import (
    HTTPException,
)
from sqlalchemy import select
from sqlalchemy import func as sa_func
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.exceptions import MediaSizeError
from app.core.jobs import ProgressReporter, noop_reporter
from app.models.entry import Entry
from app.models.media import Media
from app.models.tag import EntryTag
from app.schemas.entry import (
    EntryCreate,
    ImportSkipReason,
)
from app.services.enrichment_service import EnrichmentService
from app.services.entry_service import EntryService
from app.services.media_service import check_signature, ensure_within_media_cap
from app.services.export_service import (
    ARCHIVE_FORMAT,
)
from app.services.importers import (
    parse_csv,
    parse_dayone_zip,
    parse_diarium_json_entry,
    parse_diarium_sqlite,
    parse_markdown_entry,
)

logger = logging.getLogger(__name__)

# Uploads are spooled to disk and rejected past this size instead of being
# ``await file.read()``-ed into memory unbounded (mirrors the backup import).
# Reuses the same setting as the archive importer so one knob governs both.
MAX_IMPORT_MEMBER_BYTES = 64 * 1024 * 1024  # per-zip-member uncompressed cap


# How many per-record skip reasons to echo back (the ``skipped`` count stays
# exact; the detail list is truncated so a huge bad import can't blow up the
# response body).
_MAX_SKIP_REASONS = 100


# Rows per import transaction. Every row used to pay its own commit — an fsync
# each on SQLite — so a few-thousand-entry import took minutes and hammered the
# disk. 100 keeps any single transaction (and its lock) small while amortising
# the cost ~100x.
IMPORT_COMMIT_CHUNK = 100


# Import modes. "merge" reconciles with rows already imported (source identity
# first, date+body prefix as the fallback) and fills in missing media/events;
# "append" keeps the old always-insert behaviour.
IMPORT_MODES = ("merge", "append")


async def run_json_entry_import(
    db: AsyncSession,
    payload: list[dict[str, Any]],
    report: ProgressReporter = noop_reporter,
) -> dict[str, Any]:
    """Insert a plain JSON entry array (no media/trackers/dedup-signatures)."""
    from app.models.tag import Tag

    svc = EntryService(db)
    imported = 0
    skipped = 0
    skip_reasons: list[ImportSkipReason] = []
    tag_cache: dict[str, Tag] = {}
    # (entry_id, title, body) awaiting enrichment — queued only once the batch
    # they belong to is actually committed, because the enrichment workers use
    # their own DB sessions and would neither see nor be able to update rows
    # that are still uncommitted.
    to_enrich: list[tuple[int, str | None, str]] = []
    since_commit = 0

    async def _commit_batch() -> None:
        """Commit the in-flight chunk, then release its enrichment jobs."""
        if not imported and not to_enrich:
            return
        await db.commit()
        for entry_id, title, body in to_enrich:
            EnrichmentService.schedule(entry_id, title, body)
        to_enrich.clear()

    async def _tag_ids_for(names: list[Any]) -> list[int]:
        """Resolve tag names to ids, creating any that don't exist yet."""
        ids: list[int] = []
        for name in names:
            if not name:
                continue
            tag = tag_cache.get(name)
            if tag is None:
                res = await db.execute(select(Tag).where(Tag.name == name))
                tag = res.scalar_one_or_none()
                if tag is None:
                    tag = Tag(name=name)
                    db.add(tag)
                    await db.flush()
                tag_cache[name] = tag
            ids.append(tag.id)
        return ids

    total = len(payload)
    report("insert", 0, total)
    for idx, item in enumerate(payload):
        entry_date = item.get("entry_date")
        body = item.get("body")
        if not entry_date or not body:
            skipped += 1
            skip_reasons = _record_skip(
                skip_reasons,
                idx,
                str(entry_date or "") or None,
                item.get("title"),
                "missing entry_date or body",
            )
            report("insert", idx + 1, total)
            continue
        try:
            data = EntryCreate(
                entry_date=entry_date,
                title=item.get("title"),
                body=body,
                mood=item.get("mood"),
                tag_ids=await _tag_ids_for(item.get("tags") or []),
                latitude=item.get("latitude"),
                longitude=item.get("longitude"),
            )
            entry = await svc.create(data, commit=False)
            if not entry.is_encrypted:
                to_enrich.append((entry.id, entry.title, entry.body))
            imported += 1
        except Exception as e:
            # Roll back the partial flush (svc.create(commit=False) already
            # flushed the Entry) — otherwise the "skipped" record commits with
            # the next batch, and a flush-time failure poisons the session for
            # every remaining record in the file.
            await db.rollback()
            # Flushed-and-cached Tag rows died with the rollback; stale ids
            # would fail every later lookup.
            tag_cache.clear()
            logger.warning("Failed to import entry (date=%s)", entry_date, exc_info=True)
            skipped += 1
            skip_reasons = _record_skip(
                skip_reasons, idx, str(entry_date), item.get("title"), f"error: {e}"
            )
        report("insert", idx + 1, total)
        since_commit += 1
        if since_commit >= IMPORT_COMMIT_CHUNK:
            await _commit_batch()
            since_commit = 0
    await _commit_batch()
    report("enrich", 0, total)
    return {"imported": imported, "skipped": skipped, "skip_reasons": skip_reasons}


def _record_skip(
    reasons: list[ImportSkipReason],
    index: int,
    entry_date: str | None,
    title: str | None,
    reason: str,
) -> list[ImportSkipReason]:
    """Append a skip reason (capped) and log it, so failures aren't silent."""
    if len(reasons) < _MAX_SKIP_REASONS:
        reasons.append(
            ImportSkipReason(
                index=index,
                entry_date=entry_date,
                title=(title[:120] if title else None),
                reason=reason[:300],
            )
        )
    logger.info("Import skipped record %d (date=%s): %s", index, entry_date, reason)
    return reasons


def _zip_members(z: zipfile.ZipFile) -> list[str]:
    """Names of the archive's file members (directories excluded)."""
    return [n for n in z.namelist() if not n.endswith("/")]


def _read_member(z: zipfile.ZipFile, name: str) -> bytes:
    """Read one zip member, refusing decompression-bomb members up front.

    ``ZipInfo.file_size`` is the declared uncompressed size, so checking it
    before ``read()`` bounds the memory a single member can consume.
    """
    info = z.getinfo(name)
    if info.file_size > MAX_IMPORT_MEMBER_BYTES:
        raise HTTPException(
            status_code=413,
            detail=(
                f"Archive member {name!r} is {info.file_size} bytes uncompressed, "
                f"above the {MAX_IMPORT_MEMBER_BYTES}-byte limit."
            ),
        )
    return z.read(name)


def parse_import_file(
    filename: str, upload_path: Path
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Detect the import format and parse the spooled upload into records.

    Synchronous by design and always run via ``asyncio.to_thread``: a
    multi-gigabyte .diary SQLite parse or 2 GiB spool read must not freeze the
    event loop — /health and the desktop shell's shutdown-state polling have to
    stay responsive while an import is in flight (the shell reads "unreachable"
    as "safe to kill").
    """
    entries_data: list[dict[str, Any]] = []
    archive_notes: list[dict[str, Any]] = []

    if filename.endswith(".diary"):
        # Diarium .diary SQLite database — parsing lives in the importers
        # service. The path (not the bytes) is handed over: reading a
        # multi-gigabyte backup into memory crashed the process.
        entries_data.extend(parse_diarium_sqlite(upload_path))
        return entries_data, archive_notes

    content = upload_path.read_bytes()

    if filename.endswith(".zip"):
        # Day One exports carry Journal.json — detect and handle first.
        is_dayone = False
        zip_names: list[str] = []
        try:
            with zipfile.ZipFile(upload_path, "r") as z:
                zip_names = _zip_members(z)
                is_dayone = any(n.endswith("Journal.json") for n in zip_names)
        except zipfile.BadZipFile:
            # Format sniff: not a zip at all — fall through to the
            # non-archive importers below.
            logger.debug("Import sniff: %s is not a zip", upload_path.name)

        if is_dayone:
            entries_data.extend(parse_dayone_zip(content))
        elif "lifelogr.json" in zip_names:
            # Native archive: lifelogr.json + media/ members. Each
            # entry's media bytes are pulled here so the shared loop
            # can persist them and rewrite body URLs.
            with zipfile.ZipFile(upload_path, "r") as z:
                media_names = set(zip_names)
                doc = json.loads(_read_member(z, "lifelogr.json"))
                if doc.get("format") != ARCHIVE_FORMAT:
                    raise HTTPException(
                        status_code=422,
                        detail="Not a LifeLogr archive (unexpected format field)",
                    )
                for item in doc.get("entries", []):
                    media_items = []
                    for m in item.get("media", []):
                        member = m.get("path", "")
                        media_items.append(
                            {
                                "filename": m.get("filename"),
                                "media_type": m.get("media_type"),
                                "caption": m.get("caption"),
                                "is_inline": m.get("is_inline"),
                                "ref": m.get("ref"),
                                "data": (_read_member(z, member) if member in media_names else b""),
                            }
                        )
                    events_items = [
                        {
                            "kind": ev.get("kind"),
                            "content": ev.get("content"),
                            "label": ev.get("label"),
                        }
                        for ev in item.get("events", [])
                    ]
                    entries_data.append(
                        {
                            "entry_date": item.get("entry_date"),
                            "title": item.get("title"),
                            "body": item.get("body"),
                            "mood": item.get("mood"),
                            "tags": item.get("tags", []),
                            "latitude": item.get("latitude"),
                            "longitude": item.get("longitude"),
                            "media": media_items,
                            "events": events_items,
                        }
                    )
                # v2 archives carry notes inline (v1 archives simply
                # lack the key — same import path either way).
                for item in doc.get("notes", []):
                    for m in item.get("media", []):
                        member = m.get("path", "")
                        m["data"] = _read_member(z, member) if member in media_names else b""
                    archive_notes.append(item)
        else:
            with zipfile.ZipFile(upload_path, "r") as z:
                names = _zip_members(z)

                json_files = [n for n in names if n.endswith(".json") and n != "manifest.json"]
                if json_files:
                    for jf in json_files:
                        try:
                            entry = json.loads(_read_member(z, jf))
                            entries_data.append(parse_diarium_json_entry(entry))
                        except HTTPException:
                            raise
                        except Exception:
                            logger.warning("Failed to parse JSON entry from %s", jf, exc_info=True)

                if not json_files:
                    for n in names:
                        if n == "entries.json" or n == "diarium.json":
                            try:
                                data = json.loads(_read_member(z, n))
                                if isinstance(data, list):
                                    for entry in data:
                                        entries_data.append(parse_diarium_json_entry(entry))
                            except HTTPException:
                                raise
                            except Exception:
                                logger.warning(
                                    "Failed to parse bulk JSON from %s", n, exc_info=True
                                )

                md_files = sorted(n for n in names if n.endswith(".md"))
                for mf in md_files:
                    try:
                        raw = _read_member(z, mf).decode("utf-8")
                        entry = parse_markdown_entry(raw)
                    except (UnicodeDecodeError, ValueError) as e:
                        # A Latin-1 .md or broken frontmatter must not
                        # abort the whole import — skip the file like
                        # the JSON branches skip a bad record.
                        logger.warning("Skipping unparseable markdown member %s: %s", mf, e)
                        continue
                    if entry:
                        # Resolve the frontmatter media manifest against
                        # this zip's media/ members.
                        for m in entry.get("media", []):
                            member = m.get("path", "")
                            m["data"] = _read_member(z, member) if member in names else b""
                        entries_data.append(entry)

    elif filename.endswith(".csv"):
        entries_data.extend(parse_csv(content.decode("utf-8", errors="replace")))

    elif filename.endswith(".json"):
        try:
            data = json.loads(content)
        except json.JSONDecodeError as e:
            raise HTTPException(status_code=400, detail=f"Invalid JSON in {filename}: {e}") from e
        # A hand-edited export may have a scalar at the top level.
        items = (
            data
            if isinstance(data, list)
            else data.get("entries", [])
            if isinstance(data, dict)
            else []
        )
        for item in items:
            try:
                parsed = parse_diarium_json_entry(item)
                if not parsed.get("body") and not parsed.get("entry_date"):
                    parsed = {
                        "entry_date": item.get("entry_date") or item.get("date", "")[:10],
                        "title": item.get("title") or item.get("heading"),
                        "body": item.get("body", ""),
                        "mood": item.get("mood"),
                        "tags": item.get("tags", []),
                        "latitude": item.get("latitude"),
                        "longitude": item.get("longitude"),
                    }
            except Exception as e:
                # A malformed record must not abort the whole import: it
                # becomes a placeholder that the loop below skips, with
                # the reason surfaced in the response.
                logger.warning("Skipping malformed import record", exc_info=True)
                parsed = {
                    "entry_date": "",
                    "body": "",
                    "title": item.get("title") if isinstance(item, dict) else None,
                    "error": f"unparsable record: {e}",
                }
            entries_data.append(parsed)

    return entries_data, archive_notes


# ── Import-side media attachment ─────────────────────────────────────────────
# Bodies embed media as URLs of the form /api/v1/media/{id}/file. On import the
# media rows get NEW ids, so every parsed entry may carry a `media` payload
# list; after the rows are created the body's URLs are rewritten to point at
# the fresh ids (keyed by the export-time `ref` id).
_MEDIA_URL_RE = re.compile(r"/api/v1/media/(\d+)/file")


_VALID_IMPORT_MEDIA_TYPES = {"image", "video", "audio", "document"}


def _remap_media_urls(body: str, ref_map: dict[int, int]) -> str:
    """Rewrite /api/v1/media/{old}/file references to their imported ids."""
    if not ref_map:
        return body
    return _MEDIA_URL_RE.sub(lambda m: f"/api/v1/media/{ref_map[int(m.group(1))]}/file", body)


async def attach_imported_media(
    db: AsyncSession, entry_row: Entry, media_items: list[dict[str, Any]]
) -> dict[int, int]:
    """Persist parsed media payloads as Media rows for *entry_row*.

    Payloads come from the native archive (bytes read from the ZIP), Diarium
    ``.diary`` Media blobs, or Markdown ZIP members — each item is
    ``{filename, media_type, data | load, caption?, is_inline?, ref?}``
    (``data`` bytes or a ``load`` callable returning them). Returns
    ``{ref: new_id}`` for body-URL remapping. Bytes go through the same
    signature and size checks as uploads: an import path must never become a
    way to smuggle blocked file types past MediaService.
    """
    ref_map: dict[int, int] = {}
    for item in media_items:
        data = item.get("data") or b""
        if not data:
            # .diary imports carry a lazy ``load`` instead of the bytes, so the
            # backup's media is pulled one blob at a time, not held in RAM.
            load = item.get("load")
            data = load() if callable(load) else b""
        if not data:
            continue
        filename = (item.get("filename") or "attachment.bin").strip() or "attachment.bin"
        try:
            ensure_within_media_cap(len(data))
        except MediaSizeError:
            logger.warning(
                "Import media %s (%d bytes) exceeds the per-file cap — skipped",
                filename,
                len(data),
            )
            continue
        try:
            check_signature(data[:64], filename)
        except MediaSizeError as e:
            logger.warning("Import media %s blocked: %s", filename, e)
            continue
        media_type = (item.get("media_type") or "document").lower()
        if media_type not in _VALID_IMPORT_MEDIA_TYPES:
            media_type = "document"
        ext = Path(filename).suffix.lower()
        stored_name = f"{uuid.uuid4()}{ext}"
        dest = settings.MEDIA_DIR / f"{media_type}s" / stored_name
        dest.parent.mkdir(parents=True, exist_ok=True)
        # Off the event loop: a multi-MB attachment write would stall every
        # concurrent request for the duration of the disk I/O (the same reason
        # media_service routes its writes through to_thread).
        await asyncio.to_thread(dest.write_bytes, data)
        row = Media(
            entry_id=entry_row.id,
            filename=filename,
            media_type=media_type,
            file_size=len(data),
            storage_path=f"{media_type}s/{stored_name}",
            caption=item.get("caption") or None,
            is_inline=bool(item.get("is_inline")),
        )
        db.add(row)
        await db.flush()
        ref = item.get("ref")
        if ref is not None:
            try:
                ref_map[int(ref)] = row.id
            except (TypeError, ValueError):
                pass
    return ref_map


async def _attach_imported_events(
    db: AsyncSession, entry_row: Entry, events: list[dict[str, Any]]
) -> None:
    """Persist parsed Diarium Events rows as EntryEvent rows for *entry_row*.

    Each item is ``{kind, content, label?}`` (kind "weather" or
    "unknown:<n>"); blank content is dropped, everything else is kept
    verbatim so unknown vendor event types survive a round trip.
    """
    from app.models.entry_event import EntryEvent

    for ev in events:
        content = str(ev.get("content") or "").strip()
        if not content:
            continue
        db.add(
            EntryEvent(
                entry_id=entry_row.id,
                kind=str(ev.get("kind") or "unknown:?")[:50],
                content=content[:500],
                label=(str(ev["label"])[:255] if ev.get("label") else None),
            )
        )
    await db.flush()


async def run_entry_import(
    db: AsyncSession,
    entries_data: list[dict[str, Any]],
    skip_duplicates: bool,
    report: ProgressReporter = noop_reporter,
    *,
    mode: str = "merge",
) -> dict[str, Any]:
    """Insert or reconcile parsed entries: dedup, tags/trackers, media, events.

    Shared by /import/file's sync and job paths (and shaped for reuse); *report*
    phases: insert (done/total per parsed record).

    In ``merge`` mode a record is matched to an existing row by the source's own
    id (Diarium ``DiaryEntryId``) first, then by ``date + body[:1000] + mood``
    for rows imported before identity tracking existed. Matched rows get their
    missing media/events/tags attached — media compared by content hash, so a
    partial loss is repaired, not just a total one — and their text is updated
    only when the local copy is provably untouched since the previous import
    (``sync_hash``). Anything ambiguous becomes a conflict: local text wins and
    the pull is reported, never silently overwritten.
    """
    import hashlib
    from datetime import date as date_type

    from app.models.tag import Tag

    merge = mode == "merge" and skip_duplicates
    svc = EntryService(db)
    # Pre-load all existing tags to avoid N+1 lookups
    existing_tags_result = await db.execute(select(Tag))
    tag_cache: dict[str, Tag] = {t.name: t for t in existing_tags_result.scalars().all()}

    # Duplicate detection: (entry_date, sha256(body[:1000] + mood)) → entry id.
    # Only the first 1000 body characters are pulled from SQL (``substr``), so
    # the full body of every entry is never materialised just to fingerprint it.
    # The mood suffix keeps same-day mood-only check-ins distinct.
    existing_sigs: dict[tuple[str, str], int] = {}
    # Source identity → entry id. Deliberately includes soft-deleted rows: the
    # unique index still owns that id, and re-importing must not resurrect a
    # row the user deleted.
    external_index: dict[str, int] = {}
    if skip_duplicates:
        _rows = await db.execute(
            select(
                Entry.id,
                Entry.entry_date,
                sa_func.substr(Entry.body, 1, 1000),
                Entry.mood,
            ).where(~Entry.is_deleted)
        )
        for _id, _ed, _prefix, _mood in _rows.all():
            existing_sigs[
                (
                    str(_ed),
                    hashlib.sha256(((_prefix or "") + "\x00" + (_mood or "")).encode()).hexdigest(),
                )
            ] = _id

        incoming_external_ids = sorted(
            {str(e["external_id"]) for e in entries_data if e.get("external_id")}
        )
        for start in range(0, len(incoming_external_ids), 400):
            chunk = incoming_external_ids[start : start + 400]
            _ext_rows = await db.execute(
                select(Entry.id, Entry.external_id).where(Entry.external_id.in_(chunk))
            )
            for _id, _ext in _ext_rows.all():
                if _ext:
                    external_index[str(_ext)] = _id

    imported = 0
    updated = 0
    backfilled = 0
    conflicts = 0
    skipped = 0
    skip_reasons: list[ImportSkipReason] = []
    since_commit = 0
    # Entry id → digest multiset of its media blobs, built lazily so only
    # entries that already own media pay the file reads.
    media_hashes: dict[int, Counter[str]] = {}
    # Enrichment is queued only for rows that are already committed — the
    # workers use their own sessions and can't see uncommitted rows.
    to_enrich: list[tuple[int, str | None, str]] = []

    async def _commit_batch() -> None:
        """Commit the in-flight chunk, then release its enrichment jobs."""
        if not imported and not updated and not backfilled and not to_enrich:
            return
        await db.commit()
        for entry_id, title, body in to_enrich:
            EnrichmentService.schedule(entry_id, title, body)
        to_enrich.clear()

    total = len(entries_data)
    report("dedup", 0, total)
    report("insert", 0, total)
    for idx, entry in enumerate(entries_data):
        # An empty body is legal when the entry carries media (photo-only
        # Diarium entries), a mood (Daylio mood-only check-ins), or a title
        # (Diarium anniversary/event entries); only truly empty records are
        # skipped.
        if not entry.get("entry_date") or (
            not entry.get("body")
            and not entry.get("media")
            and not entry.get("mood")
            and not entry.get("title")
        ):
            skipped += 1
            skip_reasons = _record_skip(
                skip_reasons,
                idx,
                entry.get("entry_date") or None,
                entry.get("title"),
                str(entry.get("error") or "missing entry_date or body"),
            )
            report("insert", idx + 1, total)
            continue
        try:
            ed = entry["entry_date"]
            if isinstance(ed, str):
                ed = date_type.fromisoformat(ed[:10])

            # The dedup fingerprint includes the mood so two same-day
            # mood-only check-ins with different moods don't collapse.
            sig = (
                str(ed),
                hashlib.sha256(
                    ((entry["body"] or "")[:1000] + "\x00" + (entry.get("mood") or "")).encode()
                ).hexdigest(),
            )

            # Source identity wins over the (lossy) text fingerprint. The
            # fingerprint is only a fallback for rows imported before identity
            # tracking existed, so the first merge after upgrading adopts them
            # instead of duplicating them.
            ext_id = str(entry["external_id"]) if merge and entry.get("external_id") else None
            matched_row: Entry | None = None
            if ext_id and ext_id in external_index:
                matched_row = await db.get(Entry, external_index[ext_id])
            elif merge and sig in existing_sigs:
                candidate = await db.get(Entry, existing_sigs[sig])
                # Same text but a different source entry: keep both rather than
                # collapsing two distinct Diarium entries into one.
                if candidate is not None and (
                    not ext_id or not candidate.external_id or candidate.external_id == ext_id
                ):
                    matched_row = candidate

            if matched_row is not None:
                existing_sigs[sig] = matched_row.id
                if ext_id:
                    external_index[ext_id] = matched_row.id
                if matched_row.is_deleted:
                    skipped += 1
                    skip_reasons = _record_skip(
                        skip_reasons,
                        idx,
                        str(ed),
                        entry.get("title"),
                        "matches an entry deleted in LifeLogr",
                    )
                else:
                    outcome = await _merge_existing_entry(
                        db, matched_row, entry, tag_cache, media_hashes
                    )
                    backfilled += outcome["media"]
                    conflicts += int(outcome["conflict"])
                    if outcome["updated"]:
                        updated += 1
                        if not matched_row.is_encrypted:
                            to_enrich.append(
                                (matched_row.id, matched_row.title, matched_row.body or "")
                            )
                    else:
                        skipped += 1
                        skip_reasons = _record_skip(
                            skip_reasons,
                            idx,
                            str(ed),
                            entry.get("title"),
                            (
                                "duplicate of existing entry (conflict: kept the local edit)"
                                if outcome["conflict"]
                                else "duplicate of existing entry (merged)"
                            ),
                        )
                report("insert", idx + 1, total)
                since_commit += 1
                if since_commit >= IMPORT_COMMIT_CHUNK:
                    await _commit_batch()
                    since_commit = 0
                continue

            # Resolve tag names to IDs (create tags if needed)
            has_new_tags = False
            for tag_name in entry.get("tags", []):
                if not tag_name:
                    continue
                tag = tag_cache.get(tag_name)
                if not tag:
                    tag = Tag(name=tag_name)
                    tag_cache[tag_name] = tag
                    db.add(tag)
                    has_new_tags = True
            if has_new_tags:
                await db.flush()

            # Tracker tags (Diarium Tags.Type=2): create/flag before the entry's
            # associations are written, then stamp the verbatim reading on the
            # association row afterwards.
            trackers = entry.get("trackers") or []
            tracker_names: list[str] = []
            for tr in trackers:
                name = (tr.get("name") or "").strip()
                if not name:
                    continue
                tracker_names.append(name)
                tag = tag_cache.get(name)
                if tag is None:
                    tag = Tag(name=name, is_tracker=True)
                    tag_cache[name] = tag
                    db.add(tag)
                elif not tag.is_tracker:
                    tag.is_tracker = True
            if trackers:
                await db.flush()

            all_tag_names = list(entry.get("tags", [])) + tracker_names
            tag_ids = [tag_cache[tn].id for tn in all_tag_names if tn and tag_cache.get(tn)]

            data = EntryCreate(
                entry_date=ed,
                title=entry.get("title"),
                body=entry["body"],
                mood=entry.get("mood"),
                tag_ids=tag_ids,
                latitude=entry.get("latitude"),
                longitude=entry.get("longitude"),
            )
            created = await svc.create(data, commit=False)
            media_items = entry.get("media") or []
            if media_items:
                ref_map = await attach_imported_media(db, created, media_items)
                # Bodies reference media by URL; the imported rows have new
                # ids, so rewrite before anything (incl. enrichment) sees it.
                if ref_map and created.body:
                    created.body = _remap_media_urls(created.body, ref_map)
            events_items = entry.get("events") or []
            if events_items:
                await _attach_imported_events(db, created, events_items)
            if trackers:
                # One bulk UPDATE — the associations were flushed inside
                # svc.create; touching the ORM collection here would lazy-load
                # outside a greenlet.
                from sqlalchemy import update

                from app.models.tag import EntryTag

                for tr in trackers:
                    name = (tr.get("name") or "").strip()
                    value = tr.get("value")
                    if not name or value is None:
                        continue
                    await db.execute(
                        update(EntryTag)
                        .where(
                            EntryTag.entry_id == created.id,
                            EntryTag.tag_id == tag_cache[name].id,
                        )
                        .values(tracking_value=str(value)[:500])
                    )
            if merge:
                created.external_source = entry.get("external_source") or (
                    "diarium" if ext_id else None
                )
                created.external_id = ext_id
                created.external_updated_at = _coerce_datetime(entry.get("external_updated_at"))
                created.sync_hash = entry_text_hash(
                    created.title, created.body, created.mood, created.latitude, created.longitude
                )
                if ext_id:
                    external_index[ext_id] = created.id
            if not created.is_encrypted:
                to_enrich.append((created.id, created.title, created.body))
            existing_sigs[sig] = created.id
            imported += 1
        except Exception as e:
            # Roll back the partial flush (create(commit=False) plus any media
            # rows/files already written) so the "skipped" record can't commit
            # with the next batch — and a flush-time failure can't poison the
            # session for the rest of the file. Cached tag rows die with it.
            await db.rollback()
            tag_cache.clear()
            logger.warning(
                "Failed to import entry (date=%s): %s", entry.get("entry_date"), e, exc_info=True
            )
            skipped += 1
            skip_reasons = _record_skip(
                skip_reasons,
                idx,
                str(entry.get("entry_date") or "") or None,
                entry.get("title"),
                f"error: {e}",
            )
        report("insert", idx + 1, total)
        since_commit += 1
        if since_commit >= IMPORT_COMMIT_CHUNK:
            await _commit_batch()
            since_commit = 0

    await _commit_batch()
    report("enrich", 0, total)
    return {
        "imported": imported,
        "updated": updated,
        "skipped": skipped,
        "media_backfilled": backfilled,
        "conflicts": conflicts,
        "skip_reasons": skip_reasons,
    }


def entry_text_hash(
    title: str | None,
    body: str | None,
    mood: str | None,
    latitude: float | None,
    longitude: float | None,
) -> str:
    """Fingerprint the fields a source pull can change on an entry.

    Tags and media are reconciled additively, so they are deliberately excluded:
    a tag-only difference must not look like a text conflict. ``0`` means
    "unset" in Diarium's schema, so it hashes as empty.
    """
    import hashlib

    lat = f"{float(latitude):.6f}" if latitude else ""
    lon = f"{float(longitude):.6f}" if longitude else ""
    payload = "\x00".join([(title or "").strip(), body or "", mood or "", lat, lon])
    return hashlib.sha256(payload.encode()).hexdigest()


def _coerce_datetime(value: Any) -> datetime | None:
    """Accept a datetime (SQLite source) or an ISO string (JSON source)."""
    if value is None or isinstance(value, datetime):
        return value
    try:
        return datetime.fromisoformat(str(value))
    except ValueError:
        return None


async def entry_media_hashes(db: AsyncSession, entry_id: int) -> Counter[str]:
    """Content digests of an entry's stored media, for attachment-level dedupe.

    Files are hashed from disk because Diarium's blob identity (``DiaryMediaId``)
    does not survive a re-export; the bytes do. A row whose file vanished still
    counts as absent, so a later pull can restore it. Counted (not a set) so two
    deliberately identical photos in one entry survive a re-import.
    """
    import hashlib

    paths = (
        (await db.execute(select(Media.storage_path).where(Media.entry_id == entry_id)))
        .scalars()
        .all()
    )
    digests: Counter[str] = Counter()
    for storage_path in paths:
        try:
            # Off the event loop: hashing reads every stored attachment in
            # full, and a merge against an entry with many/large photos would
            # otherwise stall all concurrent requests for the whole read.
            data = await asyncio.to_thread((Path(settings.MEDIA_DIR) / storage_path).read_bytes)
            digests[hashlib.sha256(data).hexdigest()] += 1
        except OSError:
            logger.warning("Imported media missing on disk, cannot fingerprint: %s", storage_path)
    return digests


async def _merge_existing_entry(
    db: AsyncSession,
    row: Entry,
    entry: dict[str, Any],
    tag_cache: dict[str, Any],
    media_hashes: dict[int, Counter[str]],
) -> dict[str, Any]:
    """Fold one source record into an already-imported entry (idempotent).

    Adds only what is missing — media by content hash (a partially lost entry is
    repaired, not just a totally empty one), events by (kind, content, label),
    tags/trackers additively — and updates the text only when ``sync_hash``
    proves the local copy is untouched since the previous import. Otherwise the
    local text wins and the caller reports a conflict.
    """
    import hashlib

    from app.models.entry_event import EntryEvent
    from app.models.tag import Tag

    attached = 0
    media_items = entry.get("media") or []
    if media_items:
        known = media_hashes.get(row.id)
        if known is None:
            known = await entry_media_hashes(db, row.id)
            media_hashes[row.id] = known
        fresh: list[dict[str, Any]] = []
        for item in media_items:
            data = item.get("data") or b""
            if not data:
                load = item.get("load")
                data = load() if callable(load) else b""
            if not data:
                continue
            digest = hashlib.sha256(data).hexdigest()
            if known[digest] > 0:
                # One stored copy already matches these bytes; consume it so a
                # second identical attachment in the same entry is still added.
                known[digest] -= 1
                continue
            fresh.append({**item, "data": data, "load": None})
        if fresh:
            await attach_imported_media(db, row, fresh)
            attached = len(fresh)

    events = entry.get("events") or []
    if events:
        seen_events = {
            (kind, content, label)
            for kind, content, label in (
                await db.execute(
                    select(EntryEvent.kind, EntryEvent.content, EntryEvent.label).where(
                        EntryEvent.entry_id == row.id
                    )
                )
            ).all()
        }
        fresh_events: list[dict[str, Any]] = []
        for ev in events:
            content = str(ev.get("content") or "").strip()
            if not content:
                continue
            key = (
                str(ev.get("kind") or "unknown:?"),
                content,
                str(ev["label"]) if ev.get("label") else None,
            )
            if key in seen_events:
                continue
            seen_events.add(key)
            fresh_events.append(ev)
        if fresh_events:
            await _attach_imported_events(db, row, fresh_events)

    # Tags and tracker readings are additive: a pull must never drop a
    # LifeLogr-side #hashtag. Only fill in what the entry is missing.
    existing_tags = {
        tag_id: value
        for tag_id, value in (
            await db.execute(
                select(EntryTag.tag_id, EntryTag.tracking_value).where(EntryTag.entry_id == row.id)
            )
        ).all()
    }
    assigned = set(existing_tags)
    for tr in entry.get("trackers") or []:
        name = (tr.get("name") or "").strip()
        if not name:
            continue
        tag = tag_cache.get(name)
        if tag is None:
            tag = Tag(name=name, is_tracker=True)
            tag_cache[name] = tag
            db.add(tag)
            await db.flush()
        elif not tag.is_tracker:
            tag.is_tracker = True
        value = tr.get("value")
        if tag.id not in assigned:
            db.add(EntryTag(entry_id=row.id, tag_id=tag.id, tracking_value=None))
            assigned.add(tag.id)
            existing_tags[tag.id] = None
        if value is not None and existing_tags.get(tag.id) != str(value):
            from sqlalchemy import update as sa_update

            await db.execute(
                sa_update(EntryTag)
                .where(EntryTag.entry_id == row.id, EntryTag.tag_id == tag.id)
                .values(tracking_value=str(value)[:500])
            )
            existing_tags[tag.id] = str(value)
    for name in entry.get("tags") or []:
        if not name:
            continue
        tag = tag_cache.get(name)
        if tag is None:
            tag = Tag(name=name)
            tag_cache[name] = tag
            db.add(tag)
            await db.flush()
        if tag.id not in assigned:
            db.add(EntryTag(entry_id=row.id, tag_id=tag.id))
            assigned.add(tag.id)

    incoming_hash = entry_text_hash(
        entry.get("title"),
        entry.get("body"),
        entry.get("mood"),
        entry.get("latitude"),
        entry.get("longitude"),
    )
    current_hash = entry_text_hash(row.title, row.body, row.mood, row.latitude, row.longitude)
    updated = False
    conflict = False

    if row.external_id is None and entry.get("external_id"):
        row.external_source = entry.get("external_source") or "diarium"
        row.external_id = str(entry["external_id"])

    if row.sync_hash is None:
        # Pre-identity row (the 1393 imported before identity tracking) or the
        # first pull for this row: adopt it and record the source content as
        # the baseline WITHOUT touching local text. Fields the older import
        # never captured (geo, mood, title) are filled only when missing, so
        # they neither count as a text conflict nor overwrite anything.
        if row.title is None and entry.get("title"):
            row.title = entry.get("title")
        if row.mood is None and entry.get("mood"):
            row.mood = entry.get("mood")
        if row.latitude is None and entry.get("latitude"):
            row.latitude = entry.get("latitude")
        if row.longitude is None and entry.get("longitude"):
            row.longitude = entry.get("longitude")
        row.sync_hash = incoming_hash
    elif row.sync_hash == current_hash:
        if incoming_hash != current_hash:
            row.title = entry.get("title")
            row.body = entry.get("body") or ""
            row.mood = entry.get("mood")
            row.latitude = entry.get("latitude")
            row.longitude = entry.get("longitude")
            updated = True
        row.sync_hash = incoming_hash
    else:
        conflict = True

    source_updated_at = _coerce_datetime(entry.get("external_updated_at"))
    if source_updated_at is not None:
        row.external_updated_at = source_updated_at

    await db.flush()
    return {"media": attached, "updated": updated, "conflict": conflict}
