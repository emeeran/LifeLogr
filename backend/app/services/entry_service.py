"""Business logic for journal entries."""

import logging
import time
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from typing import Any

from sqlalchemy import Connection, delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only, selectinload
from sqlalchemy.sql.expression import Select as Select

from app.core.config import settings
from app.core.exceptions import NotFoundError, ValidationError
from app.models.entry import Entry
from app.models.media import Media
from app.models.tag import EntryTag, Tag
from app.schemas.entry import (
    CalendarEntryResponse,
    EntryCreate,
    EntryUpdate,
    JournalStatsResponse,
    MediaTypeCount,
    MoodCount,
    WeeklyCount,
)
from app.schemas.tag import TagBrief
from app.services.enrichment_service import EnrichmentService
from app.services.weather_service import schedule_weather

logger = logging.getLogger(__name__)


def _is_leap(year: int) -> bool:
    return year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)


def _word_count(text: str | None) -> int:
    """Whitespace-run word count — the one definition of "word" for the app.

    Matches the frontend helper in ``frontend/src/utils/text.ts`` (trim, split
    on whitespace runs). Used by the calendar projection so the daily
    word-count goal can total a day's entries without shipping bodies to the
    client, and by the stats aggregates.
    """
    if not text:
        return 0
    return len(text.split())


def _current_streak(dates: list[date], today: date) -> int:
    """Consecutive days with an entry ending today (or yesterday — a streak
    isn't broken just because today's entry hasn't been written yet)."""
    dayset = set(dates)
    streak = 0
    d = today if today in dayset else today - timedelta(days=1)
    while d in dayset:
        streak += 1
        d -= timedelta(days=1)
    return streak


def _longest_streak(dates: list[date]) -> int:
    """Longest run of consecutive entry days across all history."""
    longest = current = 0
    prev: date | None = None
    for d in dates:  # sorted ascending
        current = current + 1 if prev is not None and (d - prev).days == 1 else 1
        longest = max(longest, current)
        prev = d
    return longest


def _entry_list_options() -> tuple[Any, ...]:
    """Eager-load relationships + every scalar column EXCEPT the heavy ``body``.

    Built lazily (called per-query, not at module import) so it doesn't trigger
    SQLAlchemy mapper configuration before all models are registered.
    """
    return (
        load_only(
            Entry.id,
            Entry.entry_date,
            Entry.title,
            Entry.summary,
            Entry.mood,
            Entry.is_deleted,
            Entry.is_encrypted,
            Entry.deleted_at,
            Entry.latitude,
            Entry.longitude,
            Entry.location_name,
            Entry.template_id,
            Entry.created_at,
            Entry.updated_at,
        ),
        selectinload(Entry.tag_associations).selectinload(EntryTag.tag),
        selectinload(Entry.media),
        selectinload(Entry.recordings),
    )


# In-memory cache for the stats aggregates (keyed by database URL — the app
# has one DB, the tests many). Every entry mutation calls
# :func:`invalidate_stats_cache`, so the TTL only bounds staleness from
# out-of-band writes (e.g. direct imports in other processes).
_STATS_CACHE_TTL = 60.0
_stats_cache: dict[str, tuple[float, JournalStatsResponse]] = {}


def invalidate_stats_cache() -> None:
    """Drop the cached stats aggregates (call after any entry/media mutation)."""
    _stats_cache.clear()


async def get_entry_or_raise(
    db: AsyncSession, entry_id: int, *, include_deleted: bool = False
) -> Entry:
    """Return the entry by ID, raising :class:`NotFoundError` if it doesn't
    exist — or is soft-deleted, unless ``include_deleted`` (some paths, like
    attachment serving, stay valid for deleted entries)."""
    stmt = select(Entry).where(Entry.id == entry_id)
    if not include_deleted:
        stmt = stmt.where(Entry.is_deleted == False)  # noqa: E712
    entry = (await db.execute(stmt)).scalar_one_or_none()
    if not entry:
        raise NotFoundError(f"Entry {entry_id} not found")
    return entry


class EntryService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def create(self, data: EntryCreate, *, commit: bool = True) -> Entry:
        """Create a new journal entry.

        ``commit=False`` defers the commit *and* the enrichment scheduling to
        the caller: the bulk importers use it to write a whole batch in one
        transaction instead of paying a commit (an fsync) per row. Rows written
        this way are invisible to other sessions — including the background
        enrichment workers, which open their own session — until the caller
        commits, so the caller MUST commit before scheduling enrichment
        (``EnrichmentService.schedule``) for the returned ids.
        """
        if not commit:
            return await self._create_batched(data)

        entry = Entry(
            entry_date=data.entry_date,
            title=data.title,
            body=data.body,
            mood=data.mood,
            latitude=data.latitude,
            longitude=data.longitude,
            template_id=data.template_id,
            # Denormalized word count (see models/entry.py): created entries
            # are never encrypted yet (encryption happens post-create).
            word_count=_word_count(data.body),
        )
        self.db.add(entry)
        await self.db.flush()
        # Tags are explicit: the editor's chip row and the importers send
        # ``tag_ids``. A #token in the body is plain text — it does NOT create
        # tags (journal tags are managed at the bottom of the editor, not
        # inline in the text; notes still derive tags from #hashtags).
        desired = set(data.tag_ids or [])
        if desired:
            self.db.add_all([EntryTag(entry_id=entry.id, tag_id=tid) for tid in desired])
            await self.db.flush()
        await self.db.commit()
        await self.db.refresh(entry)
        invalidate_stats_cache()
        # Never enrich encrypted entries — their body column holds ciphertext,
        # which must not be sent to the LLM or indexed.
        if not entry.is_encrypted:
            EnrichmentService.schedule(entry.id, entry.title, entry.body)
            schedule_weather(entry.id, entry.latitude, entry.longitude, entry.entry_date)
        return entry

    async def _create_batched(self, data: EntryCreate) -> Entry:
        """Insert one entry inside a SAVEPOINT, leaving the commit to the caller.

        The savepoint isolates each imported row: a bad record (bad date, body
        over the column limit, …) rolls back only itself, so the rest of the
        in-flight batch survives and the per-row skip accounting stays exactly
        what the single-row-commit version produced.
        """
        async with self.db.begin_nested():
            entry = Entry(
                entry_date=data.entry_date,
                title=data.title,
                body=data.body,
                mood=data.mood,
                latitude=data.latitude,
                longitude=data.longitude,
                template_id=data.template_id,
                word_count=_word_count(data.body),
            )
            self.db.add(entry)
            await self.db.flush()
            desired = set(data.tag_ids or [])
            if desired:
                self.db.add_all([EntryTag(entry_id=entry.id, tag_id=tid) for tid in desired])
        invalidate_stats_cache()
        return entry

    async def get(self, entry_id: int) -> Entry:
        """Return a single non-deleted entry by ID."""
        return await get_entry_or_raise(self.db, entry_id)

    async def list_entries(
        self,
        offset: int,
        limit: int,
        tag_ids: list[int] | None = None,
        mood: str | None = None,
        year: int | None = None,
        month: int | None = None,
        template_id: int | None = None,
    ) -> tuple[list[Entry], int]:
        """Return paginated entries matching optional filters and total count."""
        base_q = select(Entry).options(*_entry_list_options()).where(Entry.is_deleted.is_(False))
        base_q = self._apply_filters(base_q, tag_ids, mood, year, month, template_id)
        count_q = self._apply_filters(
            select(func.count()).select_from(Entry).where(Entry.is_deleted.is_(False)),
            tag_ids,
            mood,
            year,
            month,
            template_id,
        )
        total = (await self.db.execute(count_q)).scalar_one()
        result = await self.db.execute(
            base_q.order_by(Entry.entry_date.desc()).offset(offset).limit(limit)
        )
        return list(result.scalars().all()), total

    async def list_trash(self, offset: int, limit: int) -> tuple[list[Entry], int]:
        """Return soft-deleted entries (restorable trash), newest deletion first.

        Ordered by ``deleted_at`` so the trash view can show what the retention
        sweep will purge next. Entries whose ``deleted_at`` is somehow null
        sort last (deleted_at IS NOT NULL filters nothing here — the sweep and
        purge paths key off deleted_at, so treat null as oldest).
        """
        base_q = (
            select(Entry).options(*_entry_list_options()).where(Entry.is_deleted == True)  # noqa: E712
        )
        count_q = select(func.count()).select_from(Entry).where(Entry.is_deleted == True)  # noqa: E712
        total = (await self.db.execute(count_q)).scalar_one()
        result = await self.db.execute(
            base_q.order_by(Entry.deleted_at.desc().nulls_last()).offset(offset).limit(limit)
        )
        return list(result.scalars().all()), total

    async def body_snippets(self, entry_ids: list[int]) -> dict[int, str]:
        """Server-side ~300-char body snippets for the given entries.

        Skips encrypted entries (their body is ciphertext → empty snippet; the UI
        shows 'Encrypted'). Avoids materializing full bodies into memory.
        """
        if not entry_ids:
            return {}
        rows = await self.db.execute(
            select(Entry.id, func.substr(Entry.body, 1, 300)).where(
                Entry.id.in_(entry_ids),
                Entry.is_encrypted == False,  # noqa: E712
            )
        )
        return {row[0]: (row[1] or "") for row in rows.all()}

    async def update(self, entry_id: int, data: EntryUpdate) -> Entry:
        """Update body, mood, tags, and/or location of an existing entry."""
        entry = await self.get(entry_id)
        if data.body is not None:
            entry.body = data.body
            # Keep the denormalized word count in step with the body. An
            # encrypted entry's body column is ciphertext — store 0, exactly
            # what every read path reports for it.
            entry.word_count = 0 if entry.is_encrypted else _word_count(entry.body)
        # Absent-vs-null PATCH semantics (same contract the mood line has
        # always had, spec §9 ED10): a field the client SENDS as null clears
        # it; an absent field stays untouched. The previous `is not None`
        # gates made title/location impossible to clear.
        if "title" in data.model_fields_set:
            entry.title = data.title
        if "mood" in data.model_fields_set:
            entry.mood = data.mood
        if "latitude" in data.model_fields_set:
            entry.latitude = data.latitude
        if "longitude" in data.model_fields_set:
            entry.longitude = data.longitude
        # Tags are explicit (the editor's chip row / importers send tag_ids);
        # body edits alone never re-derive tags — a #token in the body is
        # plain text for journal entries.
        desired: set[int] | None = None
        if data.tag_ids is not None:
            desired = set(data.tag_ids)
        if desired is not None:
            current = {a.tag_id for a in entry.tag_associations}
            to_add = desired - current
            to_remove = current - desired
            if to_add:
                self.db.add_all([EntryTag(entry_id=entry_id, tag_id=tid) for tid in to_add])
            if to_remove:
                await self.db.execute(
                    delete(EntryTag).where(
                        EntryTag.entry_id == entry_id, EntryTag.tag_id.in_(to_remove)
                    )
                )
        await self.db.commit()
        await self.db.refresh(entry)
        invalidate_stats_cache()
        # Never enrich encrypted entries — their body column holds ciphertext,
        # which must not be sent to the LLM or indexed.
        if not entry.is_encrypted:
            EnrichmentService.schedule(entry.id, entry.title, entry.body)
            schedule_weather(entry.id, entry.latitude, entry.longitude, entry.entry_date)
        return entry

    async def merge(self, entry_ids: list[int]) -> Entry:
        """Merge same-day entries into one, keeping the earliest as survivor.

        Bodies are concatenated chronologically and separated by a Markdown
        rule, tags take the union of every source's tags, title/mood fall back
        to the first non-null in that same order, and media/recordings/events
        are re-pointed to the survivor so nothing the day collected is lost.
        The remaining entries move to restorable trash — note that restoring
        one will NOT bring its media back, since those rows now belong to the
        survivor. Encrypted entries are refused: their body column is
        ciphertext, so concatenation would corrupt them.
        """
        from app.models.entry_event import EntryEvent
        from app.models.recording import VoiceRecording
        from app.models.video_note import VideoNote

        unique_ids = list(dict.fromkeys(entry_ids))
        if len(unique_ids) < 2:
            raise ValidationError("Merging requires at least two entries")
        entries = [await self.get(eid) for eid in unique_ids]
        entry_date = entries[0].entry_date
        if any(e.entry_date != entry_date for e in entries):
            raise ValidationError("Only entries from the same day can be merged")
        if any(e.is_encrypted for e in entries):
            raise ValidationError("Encrypted entries cannot be merged")

        entries.sort(key=lambda e: (e.created_at, e.id))
        survivor = entries[0]
        sources = entries[1:]
        source_ids = [e.id for e in sources]

        survivor.body = "\n\n---\n\n".join(e.body for e in entries)
        survivor.word_count = _word_count(survivor.body)
        survivor.title = next((e.title for e in entries if e.title), survivor.title)
        if survivor.mood is None:
            survivor.mood = next((e.mood for e in sources if e.mood), None)

        # Tags are explicit rows — union every source's tags onto the survivor.
        desired = {a.tag_id for e in entries for a in e.tag_associations}
        current = {a.tag_id for a in survivor.tag_associations}
        to_add = desired - current
        if to_add:
            self.db.add_all([EntryTag(entry_id=survivor.id, tag_id=t) for t in to_add])

        # Re-point child rows so the merged entry keeps the day's media,
        # recordings and events (purging sources would unlink their files).
        for model in (Media, VoiceRecording, EntryEvent, VideoNote):
            await self.db.execute(
                update(model).where(model.entry_id.in_(source_ids)).values(entry_id=survivor.id)
            )

        # Sources move to trash — same contract as soft_delete.
        now = datetime.now(timezone.utc)
        for e in sources:
            e.is_deleted = True
            e.deleted_at = now

        await self.db.commit()
        await self.db.refresh(survivor)
        invalidate_stats_cache()
        # Survivor's body changed and the sources are gone — stale vectors for
        # either id must not survive (ensure_fresh would reload anyway, but
        # dropping here keeps searches correct immediately).
        for e in entries:
            self._drop_from_semantic_cache(e.id)
        EnrichmentService.schedule(survivor.id, survivor.title, survivor.body)
        schedule_weather(survivor.id, survivor.latitude, survivor.longitude, survivor.entry_date)
        return survivor

    def _drop_from_semantic_cache(self, entry_id: int) -> None:
        """Best-effort: drop from the vector cache (ensure_fresh reloads on any
        divergence anyway, so a miss here self-heals on the next search)."""
        try:
            from app.services.semantic_cache import get_semantic_cache

            get_semantic_cache().remove_entry(entry_id)
        except Exception:
            logger.warning("Failed to drop entry %d from semantic cache", entry_id, exc_info=True)

    async def soft_delete(self, entry_id: int) -> None:
        """Mark entry as deleted (restorable trash — media are kept).

        Delete is recoverable: media rows and files stay until :meth:`purge`
        (explicit, or the daily trash sweep past ``TRASH_RETENTION_DAYS``).
        The restore endpoint exists but has no UI surface yet, so this is a
        backend-level safety net, not full notes-style trash UX.
        """
        entry = await self.get(entry_id)
        entry.is_deleted = True
        entry.deleted_at = datetime.now(timezone.utc)
        await self.db.commit()
        invalidate_stats_cache()
        self._drop_from_semantic_cache(entry_id)

    async def purge(self, entry_id: int) -> None:
        """Permanently delete an entry and its media/video files (no recovery).

        Removing the entry row cascades media/recordings/events/embeddings via
        FK; :meth:`_purge_many` unlinks the files AFTER the commit so a failed
        commit can never leave live rows pointing at missing files (same
        ordering rule the old soft-delete documented).
        """
        entry = await get_entry_or_raise(self.db, entry_id, include_deleted=True)
        await self._purge_many({entry.id})

    async def _purge_many(self, entry_ids: set[int]) -> None:
        """Hard-delete entries, then unlink their media and video-note files.

        The ONE path the three entry purge routes (explicit purge, empty
        trash, retention sweep) share, so the unlink-after-commit rule lives
        here exactly once: attachment paths are collected first, the rows are
        deleted and committed, and only then are files unlinked — a failed
        commit must never leave live rows pointing at missing files. Video
        notes are cleaned up like ``VideoService.delete`` does (files only;
        ``thumbnail_path`` is never populated today).
        """
        from app.models.video_note import VideoNote

        media_list = (
            (await self.db.execute(select(Media).where(Media.entry_id.in_(entry_ids))))
            .scalars()
            .all()
        )
        video_list = (
            (await self.db.execute(select(VideoNote).where(VideoNote.entry_id.in_(entry_ids))))
            .scalars()
            .all()
        )
        # Production tables pre-date CASCADE (same FK drift the bulk paths
        # handle) — purge relies on the same explicit child deletes or the
        # delete fails with "FOREIGN KEY constraint failed" on any entry that
        # has media or recordings.
        await self._bulk_delete_children(entry_ids)
        await self.db.execute(delete(Entry).where(Entry.id.in_(entry_ids)))
        await self.db.commit()

        # Media rows first, then video notes — the unlink order the three
        # blocks this helper replaced always used.
        attachments: list[Media | VideoNote] = [*media_list, *video_list]
        for row in attachments:
            file_path = settings.MEDIA_DIR / row.storage_path
            if file_path.exists():
                try:
                    file_path.unlink()
                except OSError:
                    logger.warning(
                        "Could not remove file %s for purged entry %s",
                        file_path,
                        row.entry_id,
                        exc_info=True,
                    )
        for entry_id in entry_ids:
            self._drop_from_semantic_cache(entry_id)

    async def _bulk_delete_children(self, entry_ids: set[int]) -> None:
        """Bulk-delete the child rows whose FKs predate ``ondelete=CASCADE``.

        Production DBs created media / entry_tags / voice_recordings without
        the CASCADE clause (inline migrations add columns, never rebuild
        tables), so a set-based ``DELETE FROM entries`` alone fails with
        ``FOREIGN KEY constraint failed``. Delete them explicitly first —
        voice_recordings before media, since its media_id FK is un-cascaded
        too. Fresh schemas already cascade these (deleting twice is a no-op)
        and the remaining children (video_notes, embeddings, prompts,
        sentiments, events) carry CASCADE in every schema generation.
        """
        from app.models.media import Media
        from app.models.recording import VoiceRecording
        from app.models.tag import EntryTag
        from app.models.task import Task

        await self.db.execute(delete(VoiceRecording).where(VoiceRecording.entry_id.in_(entry_ids)))
        await self.db.execute(delete(Media).where(Media.entry_id.in_(entry_ids)))
        await self.db.execute(delete(EntryTag).where(EntryTag.entry_id.in_(entry_ids)))
        # Tasks link to entries polymorphically (no DB FK, plan D6) — clear
        # the soft links so no task points at a purged entry. Links to notes
        # need no hook: notes have no hard-delete path today.
        await self.db.execute(
            update(Task)
            .where(Task.linked_entity_type == "entry", Task.linked_entity_id.in_(entry_ids))
            .values(linked_entity_type=None, linked_entity_id=None)
        )

    async def empty_trash(self) -> int:
        """Purge every soft-deleted entry now (the trash view's "Empty trash").

        Same set-based path as the retention sweep, minus the cutoff: one
        query for the ids, then the shared purge helper (child deletes, one
        commit, file sweep, cache drop). Files unlink only after the commit
        succeeds.
        """
        result = await self.db.execute(select(Entry.id).where(Entry.is_deleted == True))  # noqa: E712
        ids = set(result.scalars().all())
        if not ids:
            return 0
        await self._purge_many(ids)
        logger.info("Emptied trash: purged %d entries", len(ids))
        return len(ids)

    async def purge_expired_trash(self) -> int:
        """Purge entries soft-deleted more than ``TRASH_RETENTION_DAYS`` ago.

        Returns the number purged. Runs daily from the scheduler; entries
        inside the retention window stay recoverable. ``TRASH_RETENTION_DAYS=0``
        disables the sweep entirely (trash lives until the next full reset).
        Set-based: one query for the expired ids, then the shared purge helper
        (one bulk delete, one commit, then the file sweep).
        """
        if settings.TRASH_RETENTION_DAYS <= 0:
            return 0
        cutoff = datetime.now(timezone.utc) - timedelta(days=settings.TRASH_RETENTION_DAYS)
        result = await self.db.execute(
            select(Entry.id).where(Entry.is_deleted == True, Entry.deleted_at < cutoff)  # noqa: E712
        )
        expired_ids = set(result.scalars().all())
        if not expired_ids:
            return 0
        # One bulk delete + one commit — a months-deep trash backlog sweeps in
        # a single transaction's time, not per-entry round-trips.
        await self._purge_many(expired_ids)
        logger.info("Purged %d expired trash entries", len(expired_ids))
        return len(expired_ids)

    async def restore(self, entry_id: int) -> Entry:
        """Un-delete a soft-deleted entry, attachments included.

        The FTS ``fts_entry_restore`` trigger re-indexes the entry
        automatically. Media rows and files are untouched by soft-delete, so
        restore is fully lossless — unless the entry was purged (explicitly
        or by the retention sweep), in which case it no longer exists.
        """
        # Fetch even if soft-deleted by querying without the default filter.
        result = await self.db.execute(select(Entry).where(Entry.id == entry_id))
        entry = result.scalar_one_or_none()
        if entry is None:
            raise NotFoundError(f"Entry {entry_id} not found")
        if not entry.is_deleted:
            return entry  # already live — idempotent
        entry.is_deleted = False
        entry.deleted_at = None
        await self.db.commit()
        await self.db.refresh(entry)
        invalidate_stats_cache()
        return entry

    async def get_calendar_month_light(self, year: int, month: int) -> list[CalendarEntryResponse]:
        """Return lightweight entry projections for a calendar grid.

        Unlike a full-body month query, this **excludes the body from the
        query and response** (which can be kilobytes per entry) and loads only
        the fields the grid needs: id, entry_date, title, mood, tags (batched
        in a second query to avoid N+1), and the maintained ``word_count``
        for the daily goal. For a month with many long entries this
        dramatically reduces query cost and JSON payload.
        """
        start = date(year, month, 1)
        end = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)

        entries_result = await self.db.execute(
            select(
                Entry.id,
                Entry.entry_date,
                Entry.title,
                Entry.mood,
                Entry.is_encrypted,
                Entry.word_count,
            )
            .where(Entry.is_deleted == False, Entry.entry_date >= start, Entry.entry_date < end)  # noqa: E712
            .order_by(Entry.entry_date)
        )
        rows = entries_result.all()
        if not rows:
            return []

        entry_ids = [r.id for r in rows]
        tags_result = await self.db.execute(
            select(EntryTag.entry_id, Tag.id, Tag.name)
            .join(Tag, EntryTag.tag_id == Tag.id)
            .where(EntryTag.entry_id.in_(entry_ids))
        )
        tags_map: dict[int, list[TagBrief]] = {}
        for tr in tags_result.all():
            tags_map.setdefault(tr.entry_id, []).append(TagBrief(id=tr.id, name=tr.name))

        return [
            CalendarEntryResponse(
                id=r.id,
                entry_date=r.entry_date,
                title=r.title,
                mood=r.mood,
                is_encrypted=r.is_encrypted,
                # Count comes from the maintained column — the body never
                # leaves storage for the calendar. Encrypted bodies are
                # ciphertext, so count 0; NULL covers rows written by
                # out-of-band SQL before the boot backfill healed them.
                word_count=0 if r.is_encrypted else (r.word_count or 0),
                tags=tags_map.get(r.id, []),
            )
            for r in rows
        ]

    async def get_stats(self, weeks: int = 12) -> JournalStatsResponse:
        """Journal aggregates for the stats dashboard, cached in memory.

        One query pass per component (dates, words, moods, media). Total words
        SUMs the maintained ``word_count`` column instead of loading every
        body; rows whose count is still NULL (pre-column rows or out-of-band
        SQL writes, healed by the boot backfill) fall back to the old
        body-scan path so totals never silently drop.
        """
        bind = self.db.get_bind()
        # A Connection exposes .engine; an Engine is already what we want. The
        # getattr dance is untyped — narrow explicitly for mypy and readers.
        engine = bind.engine if isinstance(bind, Connection) else bind
        cache_key = str(engine.url)
        now = time.monotonic()
        hit = _stats_cache.get(cache_key)
        if hit is not None and now - hit[0] < _STATS_CACHE_TTL:
            return hit[1]

        today = date.today()

        dates_result = await self.db.execute(
            select(Entry.entry_date)
            .where(
                Entry.is_deleted == False,  # noqa: E712
                # Exclude year-1 tick-epoch artifacts (would poison streaks).
                Entry.entry_date >= date(2, 1, 1),
            )
            .distinct()
        )
        dates = sorted(d for (d,) in dates_result.all())

        total_entries_result = await self.db.execute(
            select(func.count()).select_from(Entry).where(Entry.is_deleted == False)  # noqa: E712
        )
        total_entries = total_entries_result.scalar_one()

        # Encrypted entries are excluded, exactly as before: their body is
        # ciphertext, so neither the maintained count nor the fallback scan
        # can say anything truthful about their words.
        uncounted_result = await self.db.execute(
            select(func.count())
            .select_from(Entry)
            .where(
                Entry.is_deleted == False,  # noqa: E712
                Entry.is_encrypted == False,  # noqa: E712
                Entry.word_count.is_(None),
            )
        )
        if uncounted_result.scalar_one():
            words_result = await self.db.execute(
                select(Entry.body).where(
                    Entry.is_deleted == False,  # noqa: E712
                    Entry.is_encrypted == False,  # noqa: E712
                )
            )
            total_words = sum(_word_count(body) for (body,) in words_result.all())
        else:
            total_words = int(
                (
                    await self.db.execute(
                        select(func.sum(Entry.word_count)).where(
                            Entry.is_deleted == False,  # noqa: E712
                            Entry.is_encrypted == False,  # noqa: E712
                        )
                    )
                ).scalar()
                or 0
            )

        mood_result = await self.db.execute(
            select(Entry.mood, func.count())
            .where(Entry.is_deleted == False, Entry.mood.is_not(None))  # noqa: E712
            .group_by(Entry.mood)
        )
        moods = [MoodCount(mood=mood, count=count) for mood, count in mood_result.all()]

        media_result = await self.db.execute(
            select(Media.media_type, func.count()).group_by(Media.media_type)
        )
        media = [MediaTypeCount(media_type=t, count=c) for t, c in media_result.all()]

        # Trailing N-week window, Monday-start, zero-filled.
        this_week = today - timedelta(days=today.weekday())
        per_week: Counter[date] = Counter()
        for d in dates:
            per_week[d - timedelta(days=d.weekday())] += 1
        weekly = [
            WeeklyCount(
                week_start=this_week - timedelta(weeks=i),
                count=per_week.get(this_week - timedelta(weeks=i), 0),
            )
            for i in range(weeks - 1, -1, -1)
        ]

        stats = JournalStatsResponse(
            total_entries=total_entries,
            total_words=total_words,
            current_streak=_current_streak(dates, today),
            longest_streak=_longest_streak(dates),
            weekly=weekly,
            moods=moods,
            media=media,
        )
        _stats_cache[cache_key] = (now, stats)
        return stats

    async def get_on_this_day(self, today: date) -> list[CalendarEntryResponse]:
        """Entries written on ``today``'s month/day in prior years.

        Same lightweight projection as the calendar month query (no body —
        titles/mood/tags only, tags batched in a second query). Year-1 rows
        (Diarium's .NET-tick epoch artifacts) are excluded via the
        ``>= date(2, 1, 1)`` bound rather than a per-row check.

        Feb 29 entries surface on Feb 28 of a non-leap year — the only day
        they'd otherwise never be shown on — so their anniversary is skipped
        in leap years alone, not silently dropped forever.
        """
        mmdd = today.strftime("%m-%d")
        patterns = [mmdd]
        if today.month == 2 and today.day == 28 and not _is_leap(today.year):
            patterns.append("02-29")

        rows_result = await self.db.execute(
            select(Entry.id, Entry.entry_date, Entry.title, Entry.mood, Entry.is_encrypted)
            .where(
                Entry.is_deleted == False,  # noqa: E712
                Entry.entry_date >= date(2, 1, 1),
                Entry.entry_date < date(today.year, 1, 1),
                func.strftime("%m-%d", Entry.entry_date).in_(patterns),
            )
            .order_by(Entry.entry_date)
        )
        rows = rows_result.all()
        if not rows:
            return []

        entry_ids = [r.id for r in rows]
        tags_result = await self.db.execute(
            select(EntryTag.entry_id, Tag.id, Tag.name)
            .join(Tag, EntryTag.tag_id == Tag.id)
            .where(EntryTag.entry_id.in_(entry_ids))
        )
        tags_map: dict[int, list[TagBrief]] = {}
        for tr in tags_result.all():
            tags_map.setdefault(tr.entry_id, []).append(TagBrief(id=tr.id, name=tr.name))

        return [
            CalendarEntryResponse(
                id=r.id,
                entry_date=r.entry_date,
                title=r.title,
                mood=r.mood,
                is_encrypted=r.is_encrypted,
                tags=tags_map.get(r.id, []),
            )
            for r in rows
        ]

    async def search(self, query: str, offset: int, limit: int) -> tuple[list[Entry], int]:
        """Full-text search via FTS5 index (falls back to ILIKE on error).

        FTS5 uses the dedicated ``entries_fts`` virtual table maintained by
        triggers, so this is index-backed and sargable — unlike the previous
        ``ILIKE '%..%'`` which forced a full table scan.
        """
        from sqlalchemy import text as sa_text

        # Sanitise the query for FTS5 MATCH (shared helper quotes each token).
        from app.core.fts import sanitize_fts_query

        fts_query = sanitize_fts_query(query)

        try:
            fts_sql = sa_text(
                """
                SELECT e.id FROM entries_fts fts
                JOIN entries e ON e.id = fts.rowid
                WHERE entries_fts MATCH :q AND e.is_deleted = 0
                ORDER BY bm25(entries_fts)
                LIMIT :lim OFFSET :off
                """
            )
            rows = (
                await self.db.execute(fts_sql, {"q": fts_query, "lim": limit, "off": offset})
            ).fetchall()
            entry_ids = [r[0] for r in rows]
            if entry_ids:
                count_sql = sa_text(
                    "SELECT COUNT(*) FROM entries_fts fts JOIN entries e ON e.id = fts.rowid "
                    "WHERE entries_fts MATCH :q AND e.is_deleted = 0"
                )
                total = (await self.db.execute(count_sql, {"q": fts_query})).scalar_one()
                result = await self.db.execute(
                    select(Entry).options(*_entry_list_options()).where(Entry.id.in_(entry_ids))
                )
                # Preserve FTS order
                entry_map = {e.id: e for e in result.scalars().all()}
                return [entry_map[eid] for eid in entry_ids if eid in entry_map], total
            # FTS returned 0 rows — fall through to ILIKE fallback (handles
            # the case where FTS triggers aren't installed, e.g. test DB).
        except Exception:
            logger.warning("FTS search failed, falling back to ILIKE", exc_info=True)

        # FTS unavailable — ILIKE fallback (rare; e.g. corrupt index)
        pattern = f"%{query}%"
        base = (
            select(Entry)
            .options(*_entry_list_options())
            .where(
                Entry.is_deleted == False,  # noqa: E712
                (Entry.body.ilike(pattern)) | (Entry.title.ilike(pattern)),
            )
        )
        total = (
            await self.db.execute(select(func.count()).select_from(base.subquery()))
        ).scalar_one()
        result = await self.db.execute(
            base.order_by(Entry.entry_date.desc()).offset(offset).limit(limit)
        )
        return list(result.scalars().all()), total

    @staticmethod
    def _apply_filters(
        q: Select[Any],
        tag_ids: list[int] | None,
        mood: str | None,
        year: int | None,
        month: int | None,
        template_id: int | None = None,
    ) -> Select[Any]:
        """Apply common filters to an entry query.

        Date filters use **sargable** range bounds (``>= date(...) AND
        < date(...+1)``) so SQLite can use ``ix_entries_deleted_date``.
        The previous ``strftime('%Y', entry_date)`` formulation wrapped the
        column in a function, defeating the index and forcing a full scan.
        When only ``month`` is given (no year) — a rare any-year query —
        we fall back to ``strftime`` since a range is impossible without a year.
        Tag filtering uses an ``IN (subquery)`` rather than a join: an inner join
        to ``entry_tags`` emitted one row per matching tag, so an entry carrying
        two of the requested tags appeared twice in the list **and** inflated the
        total count.
        """
        if tag_ids:
            q = q.where(Entry.id.in_(select(EntryTag.entry_id).where(EntryTag.tag_id.in_(tag_ids))))
        if mood:
            q = q.where(Entry.mood == mood)
        if template_id is not None:
            q = q.where(Entry.template_id == template_id)
        if year and month:
            start = date(year, month, 1)
            end = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
            q = q.where(Entry.entry_date >= start, Entry.entry_date < end)
        elif year:
            q = q.where(
                Entry.entry_date >= date(year, 1, 1),
                Entry.entry_date < date(year + 1, 1, 1),
            )
        elif month:
            # Month-only (any year) — rare; strftime is the only option.
            q = q.where(func.strftime("%m", Entry.entry_date) == str(month).zfill(2))
        return q
