"""Journal entry route handlers."""

from __future__ import annotations

import asyncio
import io
import json
import logging
import secrets
from collections.abc import Awaitable, Callable
from datetime import date, datetime
from pathlib import Path
from typing import Any

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    HTTPException,
    Query,
    UploadFile,
)
from fastapi import Path as PathParam
from fastapi.responses import FileResponse, StreamingResponse
from starlette.background import BackgroundTask
from sqlalchemy import or_ as sa_or
from sqlalchemy import select
from sqlalchemy import func as sa_func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.config import settings
from app.core.database import Base, get_db
from app.core.jobs import ProgressReporter, noop_reporter
from app.core.jobs import start_data_job as _start_data_job
from app.core.jobs import start_export_job
from app.routers._params import parse_tag_ids
from app.models.entry import Entry
from app.schemas.entry import (
    CalendarEntryResponse,
    EntryCreate,
    EntryEventBrief,
    EntryListItem,
    EntryMergeRequest,
    EntryListResponse,
    EntryResponse,
    EntryUpdate,
    GeotagItem,
    GeotagResponse,
    JournalStatsResponse,
    ResetRequest,
    TrashItemResponse,
    TrashListResponse,
)
from app.schemas.tag import TagBrief
from app.services.entry_service import EntryService
from app.services.media_service import spool_upload
from app.services.export_service import (
    ExportService,
    build_markdown_zip,
    build_archive,
    build_daylio_csv,
    build_dayone_zip,
    build_diarium_database,
    load_export_entries,
)

from app.services.entry_import_service import (
    IMPORT_MODES,
    entry_text_hash,
    parse_import_file,
    run_entry_import,
    run_json_entry_import,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/entries", tags=["entries"])


def _to_response(entry: Entry) -> EntryResponse:
    """Convert an Entry ORM object to EntryResponse schema."""
    return EntryResponse(
        id=entry.id,
        entry_date=entry.entry_date,
        title=entry.title,
        body=entry.body,
        mood=entry.mood,
        is_deleted=entry.is_deleted,
        is_encrypted=entry.is_encrypted,
        tags=[
            TagBrief(
                id=a.tag.id,
                name=a.tag.name,
                is_tracker=a.tag.is_tracker,
                tracking_value=a.tracking_value,
            )
            for a in entry.tag_associations
            if a.tag
        ],
        events=[
            EntryEventBrief(id=ev.id, kind=ev.kind, content=ev.content, label=ev.label)
            for ev in entry.events
        ],
        media_count=len(entry.media),
        has_recording=len(entry.recordings) > 0,
        latitude=entry.latitude,
        longitude=entry.longitude,
        location_name=entry.location_name,
        template_id=entry.template_id,
        created_at=entry.created_at,
        updated_at=entry.updated_at,
    )


def _to_list_item(entry: Entry, snippet: str) -> EntryListItem:
    """Convert an Entry (loaded WITHOUT its body) to a lightweight list item.

    ``snippet`` is a server-side truncation of the body (empty for encrypted
    entries), so the full body never has to be loaded for list/timeline views.
    """
    return EntryListItem(
        id=entry.id,
        entry_date=entry.entry_date,
        title=entry.title,
        body_snippet=snippet,
        mood=entry.mood,
        is_deleted=entry.is_deleted,
        is_encrypted=entry.is_encrypted,
        tags=[TagBrief(id=a.tag.id, name=a.tag.name) for a in entry.tag_associations if a.tag],
        media_count=len(entry.media),
        has_recording=len(entry.recordings) > 0,
        latitude=entry.latitude,
        longitude=entry.longitude,
        location_name=entry.location_name,
        template_id=entry.template_id,
        created_at=entry.created_at,
        updated_at=entry.updated_at,
    )


@router.post("", response_model=EntryResponse, status_code=201)
async def create_entry(data: EntryCreate, db: AsyncSession = Depends(get_db)) -> Any:
    """Create a new journal entry."""
    svc = EntryService(db)
    return _to_response(await svc.create(data))


@router.get("", response_model=EntryListResponse)
async def list_entries(
    offset: int = Query(0, ge=0),
    limit: int = Query(20, ge=1, le=100),
    tag_ids: str | None = Query(None),
    mood: str | None = None,
    year: int | None = Query(None, ge=1, le=9999),
    month: int | None = Query(None, ge=1, le=12),
    template_id: int | None = Query(None, description="Only entries created from this template"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """List entries with optional filters and pagination."""
    svc = EntryService(db)
    parsed_tag_ids = parse_tag_ids(tag_ids)
    entries, total = await svc.list_entries(
        offset, limit, parsed_tag_ids, mood, year, month, template_id
    )
    snippets = await svc.body_snippets([e.id for e in entries])
    return EntryListResponse(
        items=[_to_list_item(e, snippets.get(e.id, "")) for e in entries],
        total=total,
        offset=offset,
        limit=limit,
    )


@router.get("/trash", response_model=TrashListResponse)
async def list_trash(
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """List soft-deleted entries (restorable trash), newest deletion first."""
    svc = EntryService(db)
    entries, total = await svc.list_trash(offset, limit)
    snippets = await svc.body_snippets([e.id for e in entries])
    return TrashListResponse(
        items=[
            TrashItemResponse(
                id=e.id,
                entry_date=e.entry_date,
                title=e.title,
                body_snippet=snippets.get(e.id, ""),
                mood=e.mood,
                is_encrypted=e.is_encrypted,
                tags=[TagBrief(id=a.tag.id, name=a.tag.name) for a in e.tag_associations if a.tag],
                media_count=len(e.media),
                has_recording=len(e.recordings) > 0,
                deleted_at=e.deleted_at or e.updated_at,
                created_at=e.created_at,
            )
            for e in entries
        ],
        total=total,
        offset=offset,
        limit=limit,
    )


@router.delete("/trash", response_model=dict[str, int])
async def empty_trash(db: AsyncSession = Depends(get_db)) -> dict[str, int]:
    """Permanently purge every soft-deleted entry (files included — no recovery).

    Registered before the ``/{entry_id}`` routes: Starlette matches by path
    regex in registration order, and ``/{entry_id}`` would swallow "trash"
    and 422. Sits behind the destructive-origin guard like the per-entry
    purge: a hostile loopback page must not be able to mass-destroy via
    trash either.
    """
    purged = await EntryService(db).empty_trash()
    return {"purged": purged}


@router.get("/calendar/{year}/{month}", response_model=list[CalendarEntryResponse])
async def calendar_view(
    year: int = PathParam(ge=1, le=9999),
    month: int = PathParam(ge=1, le=12),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Return lightweight entry projections for a calendar month.

    Excludes body/media fields to keep the payload small — the grid only
    needs id, date, title, mood, and tags.
    """
    svc = EntryService(db)
    return await svc.get_calendar_month_light(year, month)


@router.get("/stats", response_model=JournalStatsResponse)
async def journal_stats(
    weeks: int = Query(12, ge=1, le=52),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Aggregates for the stats dashboard (streaks, words, weekly histogram,
    mood + media counts). Cached in memory; invalidated on entry mutations."""
    svc = EntryService(db)
    return await svc.get_stats(weeks=weeks)


@router.get("/on-this-day", response_model=list[CalendarEntryResponse])
async def on_this_day(db: AsyncSession = Depends(get_db)) -> Any:
    """Entries written on today's month/day in prior years (leap-day aware)."""
    from datetime import date as date_type

    svc = EntryService(db)
    return await svc.get_on_this_day(date_type.today())


@router.get("/geotags", response_model=GeotagResponse)
async def list_geotags(
    offset: int = Query(0, ge=0),
    limit: int = Query(500, ge=1, le=5000),
    start_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    end_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Entries with coordinates, for the map view.

    Excludes deleted entries and the (0, 0) null-island artifact. Only the
    lightweight projection is returned — bodies never leave the API for the
    map; the client links back to the entry for content.
    """

    filters = [
        Entry.is_deleted.is_(False),
        Entry.latitude.is_not(None),
        # GeotagItem (and Leaflet) need both coordinates; a lat-only row would
        # break the map client anyway, so the filter matches the contract.
        Entry.longitude.is_not(None),
        sa_or(Entry.latitude != 0, Entry.longitude != 0),
    ]
    if start_date:
        filters.append(Entry.entry_date >= start_date)
    if end_date:
        filters.append(Entry.entry_date <= end_date)

    total = (
        await db.execute(select(sa_func.count()).select_from(Entry).where(*filters))
    ).scalar_one()
    rows = (
        (
            await db.execute(
                select(Entry)
                .where(*filters)
                .options(selectinload(Entry.media))
                .order_by(Entry.entry_date.desc(), Entry.id.desc())
                .offset(offset)
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )

    items = []
    for entry in rows:
        first_image = next((m for m in entry.media if m.media_type == "image"), None)
        # The query filters both coordinates non-null (and the map client
        # requires them) — narrow so the strict schema constructor type-checks.
        assert entry.latitude is not None and entry.longitude is not None
        items.append(
            GeotagItem(
                id=entry.id,
                entry_date=entry.entry_date,
                title=entry.title,
                latitude=entry.latitude,
                longitude=entry.longitude,
                location_name=entry.location_name,
                is_encrypted=entry.is_encrypted,
                media_id=first_image.id if first_image else None,
            )
        )
    return GeotagResponse(items=items, total=total, offset=offset, limit=limit)


@router.get("/search", response_model=EntryListResponse)
async def search_entries(
    q: str = Query(..., min_length=1),
    offset: int = Query(0, ge=0),
    limit: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Full-text search on entry bodies."""
    svc = EntryService(db)
    entries, total = await svc.search(q, offset, limit)
    snippets = await svc.body_snippets([e.id for e in entries])
    return EntryListResponse(
        items=[_to_list_item(e, snippets.get(e.id, "")) for e in entries],
        total=total,
        offset=offset,
        limit=limit,
    )


async def _export_entries(
    session: AsyncSession,
    start_date: date | None,
    end_date: date | None,
    *,
    only_new: bool = False,
) -> list[Entry]:
    """Archive-grade export query: tags + media + events eager-loaded."""
    return await load_export_entries(
        session,
        start_date,
        end_date,
        only_new=only_new,
        with_media=True,
        with_events=True,
    )


async def _run_note_archive_import(db: AsyncSession, items: list[dict[str, Any]]) -> dict[str, Any]:
    """Restore the notes carried in a native archive (v2) after the entries."""
    from app.services.notes_export_service import NotesExportService

    result = await NotesExportService(db).import_items(items)
    logger.info(
        "Archive notes import: %d imported, %d skipped",
        result["imported"],
        result["skipped"],
    )
    return result


async def _load_archive_notes(session: AsyncSession) -> list[dict[str, Any]]:
    """Serialize non-deleted notes for the native archive (v2).

    Mirrors NotesExportService.export_json's item shape (encrypted notes keep
    their placeholder body) plus a ``media`` list whose ``path`` members point
    at ``media/<storage_path>`` in the archive; ``ref`` is the export-time id
    the importer rewrites body URLs to.
    """
    from app.models.note import Note, NoteTag
    from app.services.notes_export_service import ENCRYPTED_PLACEHOLDER

    res = await session.execute(
        select(Note)
        .where(Note.is_deleted.is_(False))
        .options(
            selectinload(Note.folder),
            selectinload(Note.tag_associations).selectinload(NoteTag.tag),
            selectinload(Note.pages),
            selectinload(Note.media),
        )
        .order_by(Note.created_at)
    )
    notes = []
    for n in res.scalars():
        notes.append(
            {
                "title": n.title,
                "body": ENCRYPTED_PLACEHOLDER if n.is_encrypted else (n.body or ""),
                "is_encrypted": n.is_encrypted,
                "is_pinned": n.is_pinned,
                "color": n.color,
                "folder": n.folder.name if n.folder else None,
                "tags": [nt.tag.name for nt in n.tag_associations],
                "pages": [{"title": p.title, "body": p.body} for p in n.pages],
                "media": [
                    {
                        "ref": m.id,
                        "path": f"media/{m.storage_path}",
                        "filename": m.filename,
                        "media_type": m.media_type,
                        "caption": m.caption,
                    }
                    for m in n.media
                    # NOTE: encrypted notes' media stays here **as ciphertext** —
                    # this is the native backup format; restore needs rows and
                    # files (design §9). Share exports omit them instead.
                    if (settings.MEDIA_DIR / m.storage_path).is_file()
                ],
            }
        )
    return notes


def _staged_file_response(path: Path, filename: str, media_type: str) -> FileResponse:
    """Serve a staged export file, unlinking it after the response is sent.

    The media-heavy export builders write archives straight to DATA_DIR/tmp
    (never in RAM); this is the matching serve-and-cleanup half.
    """
    return FileResponse(
        path=path,
        media_type=media_type,
        filename=filename,
        background=BackgroundTask(path.unlink, True),
    )


async def _run_export(
    background_tasks: BackgroundTasks,
    kind: str,
    filename: str,
    media_type: str,
    as_job: bool,
    db: AsyncSession,
    build: Callable[[AsyncSession, ProgressReporter], Awaitable[Path]],
) -> Any:
    """Shared export plumbing: a polled job when ``as_job``, else a staged file.

    ``build(session, report)`` returns the staged file path. In job mode it
    runs against a fresh session with a live progress reporter; in request
    mode against ``db`` with a no-op reporter, and the result is served (and
    unlinked) via :func:`_staged_file_response`.
    """
    if as_job:
        from app.core.database import async_session

        async def _build(report: ProgressReporter, session: AsyncSession) -> Path:
            return await build(session, report)

        return start_export_job(
            background_tasks,
            kind,
            filename,
            _build,
            session_factory=async_session,
        )

    staged = await build(db, noop_reporter)
    return _staged_file_response(staged, filename, media_type)


@router.get("/export/markdown")
async def export_markdown(
    background_tasks: BackgroundTasks,
    start_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    end_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    as_job: bool = Query(False, description="Build as a polled job; returns {job_id}"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Export entries as Diarium-compatible markdown files in a .zip.

    Each entry becomes one .md file with YAML frontmatter (date, mood, tags).
    Media files are included in the zip alongside their entries.
    ``as_job=true`` returns ``{job_id}``; download the finished archive from
    ``GET /api/v1/jobs/{job_id}/result``.
    """

    async def _build(session: AsyncSession, report: ProgressReporter) -> Path:
        entries = await _export_entries(session, start_date, end_date)
        # Zip assembly (deflate + copying every media file) is blocking — offload it.
        return await asyncio.to_thread(build_markdown_zip, entries, report)

    return await _run_export(
        background_tasks,
        "export-markdown",
        "diarium-export.zip",
        "application/zip",
        as_job,
        db,
        _build,
    )


@router.get("/export/html-zip")
async def export_html_zip(
    background_tasks: BackgroundTasks,
    start_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    end_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    as_job: bool = Query(False, description="Build as a polled job; returns {job_id}"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Export entries as a styled HTML archive ZIP with media attachments.

    ``website/index.html`` renders every entry; media live under
    ``attachments/<date>/<filename>`` and are referenced relatively, so the
    unzipped folder browses offline like the Markdown vault export.
    ``as_job=true`` returns ``{job_id}``; download from
    ``GET /api/v1/jobs/{job_id}/result``.
    """

    async def _build(session: AsyncSession, report: ProgressReporter) -> Path:
        return await ExportService(session).export_html_zip(start_date, end_date, report=report)

    return await _run_export(
        background_tasks,
        "export-html-zip",
        "lifelogr-export-html.zip",
        "application/zip",
        as_job,
        db,
        _build,
    )


@router.get("/export/diarium")
async def export_diarium(
    start_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    end_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Export entries as a JSON array (date/text/heading/rating/tags).

    NOTE: Diarium itself has no generic JSON import — to move entries into
    Diarium use the Daylio CSV export (its documented migration format) or the
    .diary export (native backup restore). This file exists for tooling and
    re-import into LifeLogr (also via /import/file, where the importer accepts
    both this shape and Diarium's capitalized tick-keyed object model).
    """
    mood_to_rating = {"awful": 1, "bad": 2, "meh": 3, "good": 4, "great": 5}
    entries = await _export_entries(db, start_date, end_date)

    def _build_json() -> bytes:
        export_items = []
        for entry in entries:
            tags = [a.tag.name for a in entry.tag_associations if a.tag]
            item: dict[str, Any] = {
                "date": str(entry.entry_date) + "T00:00:00.0000000+00:00",
                "text": entry.body or "",
            }
            if entry.title:
                item["heading"] = entry.title
            if entry.mood and entry.mood in mood_to_rating:
                item["rating"] = mood_to_rating[entry.mood]
            if tags:
                item["tags"] = tags
            export_items.append(item)
        return json.dumps(export_items, indent=2, ensure_ascii=False).encode("utf-8")

    # Serialising every full body is CPU-bound — offload it from the loop.
    buf = io.BytesIO(await asyncio.to_thread(_build_json))
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/json",
        headers={"Content-Disposition": "attachment; filename=diarium-export.json"},
    )


@router.get("/export/daylio-csv")
async def export_daylio_csv(
    start_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    end_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Export entries as Daylio-format CSV — Diarium's supported migration import.

    Diarium reads this via Settings → Database → Migrate from other app → CSV
    (columns: full_date, date, weekday, time, mood, activities, note_title,
    note; mood words awful/bad/meh/good/rad). CSV carries text, mood and tags;
    use the .diary export for a full-fidelity backup restore instead.
    """
    entries = await _export_entries(db, start_date, end_date)

    buf = io.BytesIO(await asyncio.to_thread(build_daylio_csv, entries))
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="lifelogr-export.csv"'},
    )


@router.get("/export/archive")
async def export_archive(
    background_tasks: BackgroundTasks,
    start_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    end_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    as_job: bool = Query(False, description="Build as a polled job; returns {job_id}"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Export entries + notes + media as the native LifeLogr archive ZIP.

    Full-fidelity, self-contained: ``lifelogr.json`` (entries with media and
    events, notes with folders/pages/attachments) plus every referenced media
    file under ``media/``. Re-imports via ``/import/file`` — media rows are
    recreated and body URLs are rewritten to the new ids. ``as_job=true``
    returns ``{job_id}``; download from ``GET /api/v1/jobs/{job_id}/result``.
    """

    async def _build(session: AsyncSession, report: ProgressReporter) -> Path:
        entries = await _export_entries(session, start_date, end_date)
        notes = await _load_archive_notes(session)
        return await asyncio.to_thread(build_archive, entries, notes, report)

    return await _run_export(
        background_tasks,
        "export-archive",
        "lifelogr-archive.zip",
        "application/zip",
        as_job,
        db,
        _build,
    )


@router.get("/export/json")
async def export_json(
    start_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    end_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Export entries as a portable LifeLogr JSON document.

    Schema: ``{"app":"lifelogr","version":1,"entries":[{entry_date,title,body,mood,tags}]}``.
    Round-trips through the ``/import/file`` JSON importer.
    """
    entries = await _export_entries(db, start_date, end_date)

    def _build_json() -> bytes:
        items: list[dict[str, Any]] = []
        for entry in entries:
            tags = [a.tag.name for a in entry.tag_associations if a.tag]
            item: dict[str, Any] = {
                "entry_date": str(entry.entry_date),
                "title": entry.title,
                "body": entry.body or "",
                "mood": entry.mood,
            }
            if tags:
                item["tags"] = tags
            items.append(item)
        payload = {"app": "lifelogr", "version": 1, "entries": items}
        return json.dumps(payload, indent=2, ensure_ascii=False).encode("utf-8")

    # Serialising every full body is CPU-bound — offload it from the loop.
    buf = io.BytesIO(await asyncio.to_thread(_build_json))
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/json",
        headers={"Content-Disposition": "attachment; filename=lifelogr-export.json"},
    )


# .NET DateTime ticks for 0001-01-01 (the epoch Diarium's DiaryEntryId is based on).
@router.get("/export/diarium-db")
async def export_diarium_db(
    background_tasks: BackgroundTasks,
    start_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    end_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    as_job: bool = Query(False, description="Build as a polled job; returns {job_id}"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Export entries as a Diarium-native .diary SQLite database.

    Produces the real Diarium schema (Entries keyed by .NET DateTime ticks,
    Tags, EntryTags) so the file can be opened/imported directly by the
    Diarium app or re-imported here via the .diary importer. Media
    attachments are embedded as real Media rows (bytes + name + order).
    ``as_job=true`` returns ``{job_id}``; download from
    ``GET /api/v1/jobs/{job_id}/result``.
    """

    async def _build(session: AsyncSession, report: ProgressReporter) -> Path:
        entries = await _export_entries(session, start_date, end_date)
        # build_diarium_database offloads its SQLite build to a worker thread.
        return await build_diarium_database(entries, report=report)

    return await _run_export(
        background_tasks,
        "export-diary",
        "lifelogr-export.diary",
        "application/octet-stream",
        as_job,
        db,
        _build,
    )


@router.get("/export/dayone-zip")
async def export_dayone_zip(
    background_tasks: BackgroundTasks,
    start_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    end_date: date | None = Query(None, description="YYYY-MM-DD, inclusive"),
    scope: str = Query(
        "new",
        description=(
            "new (default): only entries Diarium has not received — no source "
            "identity, and no entry on a day Diarium already has. all: everything."
        ),
    ),
    as_job: bool = Query(False, description="Build as a polled job; returns {job_id}"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Export entries as a Day One JSON ZIP — Diarium's attachment-capable import.

    Diarium reads this via Settings → Migrate from other app → Day One, which
    **adds** entries it has not seen and skips date/times that already exist, so
    this is the push half of a file-based sync. Media are written as
    ``photos/<md5>.<ext>`` — the naming Diarium resolves attachments by.
    Encrypted entries are skipped (their body is ciphertext) and counted in
    ``Journal.json``'s metadata. ``as_job=true`` returns ``{job_id}``; download
    from ``GET /api/v1/jobs/{job_id}/result``.
    """
    if scope not in ("new", "all"):
        raise HTTPException(
            status_code=400, detail=f"Unknown scope {scope!r}; expected 'new' or 'all'."
        )
    only_new = scope == "new"

    async def _build(session: AsyncSession, report: ProgressReporter) -> Path:
        entries = await _export_entries(session, start_date, end_date, only_new=only_new)
        return await build_dayone_zip(entries, report=report)

    return await _run_export(
        background_tasks,
        "export-dayone",
        "lifelogr-dayone.zip",
        "application/zip",
        as_job,
        db,
        _build,
    )


@router.post("/backfill-titles", response_model=dict)
async def backfill_titles(
    dry_run: bool = Query(True, description="Report what would change without writing (default)."),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Derive titles for untitled entries from their first meaningful line.

    Mirrors the editor's auto-title rule (`services/title_service.py`). Dry run
    by default — the UI shows the count and samples first. A backfilled title
    also refreshes `sync_hash`, otherwise the next Diarium pull would treat our
    own title as a local edit and report a conflict forever.
    """
    from sqlalchemy import update

    from app.services.title_service import derive_title

    rows = (
        await db.execute(
            select(
                Entry.id,
                Entry.body,
                Entry.mood,
                Entry.latitude,
                Entry.longitude,
                Entry.sync_hash,
            )
            .where(
                ~Entry.is_deleted,
                sa_func.trim(sa_func.coalesce(Entry.title, "")) == "",
            )
            .order_by(Entry.entry_date)
            .limit(5000)
        )
    ).all()

    candidates: list[tuple[int, str, str, Any, Any, Any, Any]] = []
    for entry_id, body, mood, latitude, longitude, sync_hash in rows:
        derived = derive_title(body)
        if derived:
            candidates.append((entry_id, derived, body, mood, latitude, longitude, sync_hash))

    if dry_run:
        return {
            "dry_run": True,
            "candidates": len(candidates),
            "updated": 0,
            "samples": [
                {"id": entry_id, "title": derived} for entry_id, derived, *_ in candidates[:5]
            ],
        }

    updated = 0
    for entry_id, derived, body, mood, latitude, longitude, sync_hash in candidates:
        values: dict[str, Any] = {"title": derived}
        if sync_hash is not None:
            values["sync_hash"] = entry_text_hash(derived, body, mood, latitude, longitude)
        await db.execute(update(Entry).where(Entry.id == entry_id).values(**values))
        updated += 1
    await db.commit()
    logger.info("Backfilled %d entry titles", updated)
    return {
        "dry_run": False,
        "candidates": len(candidates),
        "updated": updated,
        "samples": [{"id": entry_id, "title": derived} for entry_id, derived, *_ in candidates[:5]],
    }


@router.post("/deduplicate", response_model=dict)
async def deduplicate_entries(db: AsyncSession = Depends(get_db)) -> Any:
    """Find and soft-delete duplicate entries.

    Entries are considered duplicates if they share the same entry_date and
    normalized body (newlines/tabs/CR → spaces, space runs collapsed, trimmed,
    case-insensitive). For each group the **oldest** entry — the lowest ``id``,
    an explicit, order-independent rule — is kept and the rest are soft-deleted.
    """
    from datetime import timezone

    from sqlalchemy import bindparam, text

    # One deterministic statement: normalize, then rank each duplicate group by
    # id and keep rn = 1 (the lowest id = oldest). The previous GROUP_CONCAT(id)
    # version depended on SQLite's unspecified concatenation order to pick the
    # survivor, and collapsed only newlines, not space runs.
    result = await db.execute(
        text("""
        WITH norm AS (
            SELECT id,
                   entry_date,
                   LOWER(TRIM(
                       REPLACE(
                           REPLACE(
                               REPLACE(
                                   REPLACE(
                                       REPLACE(
                                           REPLACE(
                                               REPLACE(body, CHAR(13), '')
                                           , CHAR(10), ' ')
                                       , CHAR(9), ' ')
                                   , CHAR(12), ' ')
                               , '  ', ' ')
                           , '  ', ' ')
                       , '  ', ' '))) AS norm_body
            FROM entries
            WHERE is_deleted = 0
        ),
        ranked AS (
            SELECT entry_date,
                   norm_body,
                   id,
                   ROW_NUMBER() OVER (
                       PARTITION BY entry_date, norm_body ORDER BY id ASC
                   ) AS rn
            FROM norm
            WHERE norm_body <> ''
        )
        SELECT entry_date, norm_body, id FROM ranked WHERE rn > 1
        ORDER BY entry_date, norm_body, id
    """)
    )
    rows = result.fetchall()
    if not rows:
        return {"groups_found": 0, "duplicates_removed": 0}

    ids_to_delete = [int(row[2]) for row in rows]
    groups_found = len({(str(row[0]), str(row[1])) for row in rows})

    # One bulk UPDATE + a single commit (previously one UPDATE per id).
    await db.execute(
        text("UPDATE entries SET is_deleted = 1, deleted_at = :now WHERE id IN :ids").bindparams(
            bindparam("ids", expanding=True)
        ),
        {"now": datetime.now(timezone.utc), "ids": ids_to_delete},
    )

    await db.commit()
    from app.services.entry_service import invalidate_stats_cache

    invalidate_stats_cache()
    return {"groups_found": groups_found, "duplicates_removed": len(ids_to_delete)}


@router.post("/merge", response_model=EntryResponse)
async def merge_entries(data: EntryMergeRequest, db: AsyncSession = Depends(get_db)) -> Any:
    """Merge same-day entries into one (earliest survives; the rest move to
    trash). Media/recordings/events are re-pointed to the survivor."""
    svc = EntryService(db)
    merged = await svc.merge(data.entry_ids)
    return _to_response(merged)


@router.get("/{entry_id}", response_model=EntryResponse)
async def get_entry(entry_id: int, db: AsyncSession = Depends(get_db)) -> Any:
    """Get a single entry by ID."""
    svc = EntryService(db)
    return _to_response(await svc.get(entry_id))


@router.patch("/{entry_id}", response_model=EntryResponse)
async def update_entry(entry_id: int, data: EntryUpdate, db: AsyncSession = Depends(get_db)) -> Any:
    """Update an existing entry."""
    svc = EntryService(db)
    return _to_response(await svc.update(entry_id, data))


@router.delete("/{entry_id}", status_code=204)
async def delete_entry(entry_id: int, db: AsyncSession = Depends(get_db)) -> None:
    """Soft-delete an entry (restorable trash — media are kept)."""
    svc = EntryService(db)
    await svc.soft_delete(entry_id)


@router.delete("/{entry_id}/purge", status_code=204)
async def purge_entry(entry_id: int, db: AsyncSession = Depends(get_db)) -> None:
    """Permanently delete an entry and its media files (no recovery)."""
    svc = EntryService(db)
    await svc.purge(entry_id)


@router.post("/{entry_id}/restore", response_model=EntryResponse)
async def restore_entry(entry_id: int, db: AsyncSession = Depends(get_db)) -> Any:
    """Restore a previously soft-deleted entry (re-indexes it in FTS search)."""
    svc = EntryService(db)
    return _to_response(await svc.restore(entry_id))


# Configuration / bookkeeping tables a content reset must NOT touch: the
# migration stamp, SQLite internals, provider credentials, and the backup
# configuration + schedule (wiping those would silently disable backups).
_RESET_PROTECTED_TABLES = frozenset(
    {
        "_schema_meta",
        "alembic_version",
        "ai_providers",
        "backup_config",
        "backup_schedule",
        "backup_snapshots",
        "sync_status",
        "daily_prompts",
        "templates",
    }
)


def _reset_table_names() -> list[str]:
    """Content tables to wipe, derived from the ORM metadata.

    ``sorted_tables`` lists referenced (parent) tables first, so it is reversed
    to delete children (``entry_tags``, ``media``, …) before the rows they point
    at. Deriving the list keeps the wipe accurate as models evolve — the old
    hand-written list had already drifted (it skipped ``note_pages`` and the
    per-entry ``entry_embeddings``/``entry_sentiments``/``entry_prompts`` rows,
    and it wiped notes while the docstring claimed entries/tags only).
    """
    return [
        table.name
        for table in reversed(Base.metadata.sorted_tables)
        if table.name not in _RESET_PROTECTED_TABLES
    ]


@router.post("/reset", response_model=dict)
async def reset_database(payload: ResetRequest, db: AsyncSession = Depends(get_db)) -> Any:
    """Delete **all** user content: entries, tags, notes, folders, and their
    attachments/derived rows. Irreversible.

    Only configuration survives (AI providers, backup config/schedule,
    templates, prompts) plus internal bookkeeping tables.

    Guarded at the middleware layer (see ``main.py``): when ``API_TOKEN`` is set
    the shared-token gate requires a bearer token on every ``/api/*`` call,
    including this one; the destructive-endpoint guard additionally throttles
    this path (5/minute, always on) and rejects any Origin the deployment does
    not itself use — so a hostile page on another local port cannot drive a
    cross-site wipe the way it could against the ordinary loopback-origin rule.
    The bundled frontend sends only ``{"confirm": "RESET"}``, so the
    confirmation stays a body field rather than a handshake nonce.
    """
    if not secrets.compare_digest(payload.confirm, "RESET"):
        raise HTTPException(
            status_code=400,
            detail='Confirmation required: send {"confirm": "RESET"} to wipe the database.',
        )
    from sqlalchemy import text

    for table in _reset_table_names():
        await db.execute(text(f"DELETE FROM {table}"))
    try:
        await db.execute(text("DELETE FROM sqlite_sequence"))
    except Exception:
        logger.debug("sqlite_sequence cleanup skipped (may not exist)")
    await db.commit()
    return {"status": "ok", "message": "Database cleared."}


@router.post("/import")
async def import_entries(
    background_tasks: BackgroundTasks,
    payload: list[dict[str, Any]],
    as_job: bool = Query(False, description="Insert as a polled job; returns {job_id}"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Import entries from a JSON array. Each entry needs at least entry_date and body.

    ``as_job=true`` runs the insert loop as a job (202 ``{job_id}``) — poll
    ``GET /api/v1/jobs/{job_id}`` for insert progress.
    """
    if not as_job:
        return await run_json_entry_import(db, payload)

    def _runner(job_report: ProgressReporter) -> Awaitable[str]:
        async def _run() -> str:
            from app.core.database import async_session

            async with async_session() as session:
                result = await run_json_entry_import(session, payload, job_report)
                return f"Imported {result['imported']}, skipped {result['skipped']}"

        return _run()

    return _start_data_job(background_tasks, "import-entries", _runner)


async def _spool_upload(file: UploadFile, max_bytes: int) -> Path:
    """Spool an upload to a temp file, aborting past ``max_bytes`` with 413."""

    def _too_large(limit: int) -> Exception:
        return HTTPException(
            status_code=413,
            detail=f"Import file exceeds the {limit}-byte limit.",
        )

    suffix = Path(file.filename or "import").suffix[:16] or ".bin"
    path, _ = await spool_upload(file, max_bytes, suffix=suffix, on_overflow=_too_large)
    return path


@router.post("/import/file")
async def import_file(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    skip_duplicates: bool = Query(
        True, description="Skip entries already present (same date + body)"
    ),
    mode: str = Query(
        "merge",
        description=(
            "merge (default): match entries already imported — by source id "
            "(Diarium DiaryEntryId) first, else date + body — and attach any "
            "missing media/events. append: always insert new rows."
        ),
    ),
    as_job: bool = Query(False, description="Insert as a polled job; returns {job_id}"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Import entries from an uploaded file (ZIP, JSON, or Diarium .diary).

    The upload is spooled to a temp file behind a hard size cap rather than
    read wholesale into memory.

    Supports:
    - Diarium .diary SQLite database
    - Day One JSON export ZIP (Journal.json)
    - Diarium JSON export (array of entries with date/html/heading/tags/rating)
    - Markdown ZIP (entries/*.md with YAML frontmatter: date, mood, tags)
    - CSV

    Parsing happens synchronously (the caller tracks the upload itself);
    ``as_job=true`` runs the insert loop as a job and returns 202
    ``{job_id}`` — poll ``GET /api/v1/jobs/{job_id}`` for insert progress.
    """
    if mode not in IMPORT_MODES:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown import mode {mode!r}; expected one of {IMPORT_MODES}.",
        )
    # append is the old always-insert behaviour and overrides dedup entirely;
    # merge needs the dedup index, so skip_duplicates=false degrades to append.
    if mode == "append":
        skip_duplicates = False

    filename = file.filename or ""

    upload_path = await _spool_upload(file, settings.MAX_IMPORT_SIZE_BYTES)
    # .diary media blobs are read lazily from the spooled file during the
    # insert loop, so it is unlinked only after the import finishes (see the
    # .diary branch); every other format is fully parsed below and can go now.
    is_diary = filename.endswith(".diary")
    try:
        entries_data, archive_notes = await asyncio.to_thread(
            parse_import_file, filename, upload_path
        )
    finally:
        if not is_diary:
            upload_path.unlink(missing_ok=True)

    if not as_job:
        try:
            result = await run_entry_import(db, entries_data, skip_duplicates, mode=mode)
            if archive_notes:
                await _run_note_archive_import(db, archive_notes)
                await db.commit()
            return result
        finally:
            if is_diary:
                upload_path.unlink(missing_ok=True)

    def _runner(job_report: ProgressReporter) -> Awaitable[str]:
        async def _run() -> str:
            from app.core.database import async_session

            try:
                async with async_session() as session:
                    result = await run_entry_import(
                        session, entries_data, skip_duplicates, job_report, mode=mode
                    )
                    if archive_notes:
                        await _run_note_archive_import(session, archive_notes)
                        await session.commit()
                    detail = (
                        f"Imported {result['imported']}, updated {result['updated']}, "
                        f"skipped {result['skipped']}, media {result['media_backfilled']}"
                    )
                    if result["conflicts"]:
                        detail += f", conflicts {result['conflicts']}"
                    return detail
            finally:
                if is_diary:
                    upload_path.unlink(missing_ok=True)

        return _run()

    return _start_data_job(background_tasks, "import-entries", _runner)
