"""Post-save AI enrichment pipeline — runs embedding + analysis asynchronously."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.services.ollama_service import OllamaService, OllamaServiceError

logger = logging.getLogger(__name__)

# Track pending enrichment tasks for graceful shutdown
_pending_tasks: set[asyncio.Task[None]] = set()


# ── Concurrency cap ──────────────────────────────────────────────────────────
# ``schedule()`` is fire-and-forget, so a bulk import of N rows used to start N
# simultaneous Ollama jobs at once. A local model serves them serially anyway,
# so all that bought was N concurrent HTTP requests piling up on the event
# loop, the shared client and the user's machine. The semaphore below bounds
# how many enrichment jobs talk to the LLM at the same time.
_CONCURRENCY_DEFAULT = 3
_semaphore: asyncio.Semaphore | None = None
_semaphore_cap = 0
_semaphore_loop: asyncio.AbstractEventLoop | None = None


def enrichment_concurrency() -> int:
    """Configured cap on simultaneous enrichment jobs (always >= 1)."""
    raw = settings.ENRICHMENT_CONCURRENCY.strip()
    if not raw:
        return _CONCURRENCY_DEFAULT
    try:
        return max(1, int(raw))
    except ValueError:
        logger.warning(
            "Invalid ENRICHMENT_CONCURRENCY=%r — using the default cap of %d",
            raw,
            _CONCURRENCY_DEFAULT,
        )
        return _CONCURRENCY_DEFAULT


def _enrichment_semaphore() -> asyncio.Semaphore:
    """Semaphore limiting LLM work, (re)built whenever the cap changes or the
    event loop does — a loop-bound primitive reused across loops (tests, or an
    app restart in-process) raises 'bound to a different event loop'."""
    global _semaphore, _semaphore_cap, _semaphore_loop
    cap = enrichment_concurrency()
    loop = asyncio.get_running_loop()
    if _semaphore is None or cap != _semaphore_cap or _semaphore_loop is not loop:
        _semaphore = asyncio.Semaphore(cap)
        _semaphore_cap = cap
        _semaphore_loop = loop
    return _semaphore


class EnrichmentService:
    """Orchestrates background AI tasks after an entry or note is saved."""

    @staticmethod
    def schedule(entry_id: int, title: str | None, body: str) -> None:
        """Fire-and-forget enrichment. Does not block the save response."""
        task = asyncio.create_task(_run_enrichment(entry_id, title, body))
        _pending_tasks.add(task)
        task.add_done_callback(_pending_tasks.discard)

    @staticmethod
    def schedule_note(note_id: int, title: str | None, body: str) -> None:
        """Fire-and-forget *embedding-only* enrichment for a note.

        Notes have no sentiment/summary/reflection pipeline (entries only), so
        the note path is the embedding task alone. Never call this with
        ciphertext — callers must skip encrypted notes, exactly like entries.
        """
        task = asyncio.create_task(_run_note_enrichment(note_id, title, body))
        _pending_tasks.add(task)
        task.add_done_callback(_pending_tasks.discard)


async def cancel_pending_tasks() -> None:
    """Cancel all outstanding enrichment tasks (for graceful shutdown)."""
    for task in _pending_tasks:
        task.cancel()
    if _pending_tasks:
        await asyncio.gather(*_pending_tasks, return_exceptions=True)
    _pending_tasks.clear()


async def _run_note_enrichment(note_id: int, title: str | None, body: str) -> None:
    """Run the (embedding-only) AI tasks for a saved note."""
    try:
        async with _enrichment_semaphore():
            ollama = OllamaService()
            status = await ollama.status()
            if not status.ollama_available:
                return

            text = f"{title or ''}\n\n{body}".strip()
            if not text.strip() or not settings.AI_ENABLE_EMBEDDINGS:
                return

            await _generate_note_embedding(note_id, text, ollama)
    except Exception:
        logger.exception("Enrichment failed for note %d", note_id)


async def _run_enrichment(entry_id: int, title: str | None, body: str) -> None:
    """Run all enabled AI enrichment tasks for an entry.

    Bounded by :func:`_enrichment_semaphore` so a bulk import can't open an
    unbounded number of Ollama jobs. Each slot may still run its embedding and
    analysis tasks concurrently (they are awaited together), so the real
    in-flight request count is at most ~2x the cap.
    """
    try:
        async with _enrichment_semaphore():
            ollama = OllamaService()
            status = await ollama.status()
            if not status.ollama_available:
                return

            text = f"{title or ''}\n\n{body}".strip()
            if not text.strip():
                return

            tasks = []

            if settings.AI_ENABLE_EMBEDDINGS:
                tasks.append(_generate_embedding(entry_id, text, ollama))

            if (
                settings.AI_ENABLE_SENTIMENT
                or settings.AI_ENABLE_SUMMARIZATION
                or settings.AI_ENABLE_REFLECTION_PROMPTS
            ):
                tasks.append(_analyze_entry(entry_id, text, ollama))

            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)

    except Exception:
        logger.exception("Enrichment failed for entry %d", entry_id)


async def _owner_row_is_clear(
    session: AsyncSession, model_cls: type, id_column: str, owner_id: int
) -> bool:
    """Re-check the owner row's privacy flags immediately before a write.

    Enrichment tasks are scheduled with the *plaintext* body and can sit on
    ``_enrichment_semaphore`` for a long time (a bulk import queues dozens of
    jobs behind 3 slots). If the row was encrypted, soft-deleted or purged in
    the meantime, writing plaintext-derived data now would break the app
    invariant that encrypted rows never carry enrichment output. A missing row
    (``None``) also fails the check, which keeps the queued insert from hitting
    a dangling FK on a purged owner.
    """
    if not (hasattr(model_cls, "is_encrypted") and hasattr(model_cls, "is_deleted")):
        # Model carries no privacy flags — nothing to guard on.
        return True
    flags = (
        await session.execute(
            select(
                getattr(model_cls, "is_encrypted"),
                getattr(model_cls, "is_deleted"),
            ).where(getattr(model_cls, id_column) == owner_id)
        )
    ).first()
    return flags is not None and not flags[0] and not flags[1]


async def _entry_row_is_clear(session: AsyncSession, entry_id: int) -> bool:
    """Entry flavour of the pre-write guard (see :func:`_owner_row_is_clear`)."""
    from app.models.entry import Entry

    return await _owner_row_is_clear(session, Entry, "id", entry_id)


async def _note_row_is_clear(session: AsyncSession, note_id: int) -> bool:
    """Note flavour of the pre-write guard (see :func:`_owner_row_is_clear`)."""
    from app.models.note import Note

    return await _owner_row_is_clear(session, Note, "id", note_id)


async def _store_embedding(
    model_cls: type,
    owner_id: int,
    text: str,
    ollama: OllamaService,
    *,
    id_column: str,
    guard: Callable[[AsyncSession, int], Awaitable[bool]],
    cache_getter: Callable[[], Any],
    label: str,
) -> None:
    """Embed ``text`` and replace any stored vector for the owner row.

    Delete-then-insert (not a true upsert) so a changed embed model never
    leaves two vectors for one row. Lazily imports the session factory so a
    repointed ``app.core.database.async_session`` (tests, restores) is
    followed — the module-level binding would be stale.

    ``guard`` re-checks the *owner* row (whose table carries the privacy flags,
    unlike the embedding table) inside the write transaction: the text was
    captured as plaintext at schedule time, and a row encrypted while this
    task waited on the semaphore must not receive the resulting vector.
    """
    from app.core.database import async_session

    try:
        embedding_vec = await ollama.embed(text)
        embedding_json = json.dumps(embedding_vec)

        async with async_session() as session:
            if not await guard(session, owner_id):
                logger.info(
                    "%s %d was encrypted/deleted while enrichment waited — embedding not stored",
                    label,
                    owner_id,
                )
                return
            # Upsert: delete existing, insert new
            await session.execute(
                model_cls.__table__.delete().where(getattr(model_cls, id_column) == owner_id)  # type: ignore[attr-defined]
            )
            session.add(
                model_cls(
                    **{
                        id_column: owner_id,
                        "embedding": embedding_json,
                        "model_name": settings.OLLAMA_EMBED_MODEL,
                    }
                )
            )
            await session.commit()
        # Keep the in-memory vector cache in sync (best-effort; the per-search
        # count check reloads on any divergence regardless).
        try:
            cache_getter().update_entry(owner_id, embedding_vec)
        except Exception:
            logger.warning(
                "Failed to update semantic cache for %s %d", label, owner_id, exc_info=True
            )
        logger.info("Embedding stored for %s %d (%d dims)", label, owner_id, len(embedding_vec))

    except OllamaServiceError as exc:
        # Expected now and then (Ollama not running, a key to re-enter) and
        # already actionable: one line, not a traceback per save.
        logger.warning("Embedding skipped for %s %d: %s", label, owner_id, exc)
    except Exception:
        logger.exception("Embedding generation failed for %s %d", label, owner_id)


async def _generate_embedding(entry_id: int, text: str, ollama: OllamaService) -> None:
    """Generate and store text embedding for semantic search."""
    from app.models.embedding import EntryEmbedding
    from app.services.semantic_cache import get_semantic_cache

    await _store_embedding(
        EntryEmbedding,
        entry_id,
        text,
        ollama,
        id_column="entry_id",
        guard=_entry_row_is_clear,
        cache_getter=get_semantic_cache,
        label="entry",
    )


async def _generate_note_embedding(note_id: int, text: str, ollama: OllamaService) -> None:
    """Generate and store the note embedding for semantic search.

    Same embed model ⇒ same vector space as entries, so one query embedding
    serves both kinds.
    """
    from app.models.embedding import NoteEmbedding
    from app.services.semantic_cache import get_note_semantic_cache

    await _store_embedding(
        NoteEmbedding,
        note_id,
        text,
        ollama,
        id_column="note_id",
        guard=_note_row_is_clear,
        cache_getter=get_note_semantic_cache,
        label="note",
    )


# ── Embedding backfill ─────────────────────────────────────────────────────────
# Entries saved while Ollama was down get no embedding at all: the per-save task
# bails out on an unavailable backend and nothing ever retries, so those entries
# stay invisible to semantic/hybrid search until a manual re-save. The sweep
# below heals that: it finds live plaintext entries missing an embedding for the
# *current* model and backfills a small bounded batch. It is triggered lazily
# from the semantic search path (see ``semantic_cache``) — once per process per
# interval, never on a timer, so a scheduler change isn't needed.

# How many entries one sweep embeds (keeps a cold-start burst cheap on CPU).
_BACKFILL_BATCH = 10
# Seconds between sweeps.
_BACKFILL_INTERVAL_SECONDS = 6 * 3600
# Re-arm quickly right after a partial sweep, so a long backlog drains.
_BACKFILL_RETRY_SECONDS = 300

_backfill_last_sweep = 0.0
_backfill_retry_soon = False
_backfill_task: asyncio.Task[None] | None = None


def maybe_schedule_backfill(min_interval_seconds: int = _BACKFILL_INTERVAL_SECONDS) -> bool:
    """Schedule a backfill sweep if enough time has passed. True if scheduled.

    Cheap, lock-free guard: a monotonic timestamp check on the search path. The
    sweep itself runs detached and swallows its own errors.
    """
    global _backfill_last_sweep, _backfill_task

    if not settings.AI_ENABLE_EMBEDDINGS:
        return False
    if settings.APP_ENV.strip().lower() in ("test", "testing"):
        # Tests must not fire network calls or background embedding writes —
        # a reachable Ollama would otherwise make search assertions flaky.
        return False
    now = time.monotonic()
    interval = _BACKFILL_RETRY_SECONDS if _backfill_retry_soon else min_interval_seconds
    if now - _backfill_last_sweep < interval:
        return False
    if _backfill_task is not None and not _backfill_task.done():
        return False
    _backfill_last_sweep = now
    task = asyncio.create_task(_backfill_embeddings())
    _pending_tasks.add(task)
    task.add_done_callback(_pending_tasks.discard)
    _backfill_task = task
    return True


async def backfill_missing_embeddings(limit: int = _BACKFILL_BATCH) -> int:
    """Embed live plaintext entries missing an embedding for the current model.

    Returns the number of entries embedded. Bounded so a big backlog can't
    monopolise a local model: callers re-run the sweep later for more.
    """
    from app.core.database import async_session
    from app.models.embedding import EntryEmbedding
    from app.models.entry import Entry

    ollama = OllamaService()
    status = await ollama.status()
    if not status.ollama_available:
        return 0

    async with async_session() as session:
        rows = (
            await session.execute(
                select(Entry.id, Entry.title, Entry.body)
                .outerjoin(
                    EntryEmbedding,
                    (EntryEmbedding.entry_id == Entry.id)
                    & (EntryEmbedding.model_name == settings.OLLAMA_EMBED_MODEL),
                )
                .where(
                    ~Entry.is_deleted,
                    ~Entry.is_encrypted,  # never embed ciphertext
                    EntryEmbedding.id.is_(None),
                )
                .order_by(Entry.entry_date.desc())
                .limit(limit)
            )
        ).all()

    embedded = 0
    for entry_id, title, body in rows:
        text = f"{title or ''}\n\n{body}".strip()
        if not text:
            continue
        try:
            await _generate_embedding(int(entry_id), text, ollama)
            embedded += 1
        except Exception:
            logger.warning("Backfill embedding failed for entry %s", entry_id, exc_info=True)
    if embedded:
        logger.info("Embedding backfill stored %d/%d missing vectors", embedded, len(rows))
    return embedded


async def _backfill_embeddings() -> None:
    """Detected-failure wrapper around :func:`backfill_missing_embeddings`."""
    global _backfill_retry_soon
    try:
        embedded = await backfill_missing_embeddings()
        # More to do? Re-arm on the short interval so the backlog drains.
        _backfill_retry_soon = embedded >= _BACKFILL_BATCH
    except Exception:
        logger.warning("Embedding backfill sweep failed", exc_info=True)
        _backfill_retry_soon = False


async def _analyze_entry(entry_id: int, text: str, ollama: OllamaService) -> None:
    """Run combined sentiment + summary + prompts analysis."""
    from app.core.database import async_session  # lazy — see _generate_embedding

    try:
        analysis = await ollama.analyze_entry(text)
        if not analysis:
            return

        async with async_session() as session:
            # Privacy seam, same as _store_embedding: the analysis was computed
            # from the plaintext captured at schedule time — an entry encrypted
            # (or deleted) while this task waited must not get the results.
            if not await _entry_row_is_clear(session, entry_id):
                logger.info(
                    "Entry %d was encrypted/deleted while enrichment waited — analysis not stored",
                    entry_id,
                )
                return
            # Store sentiment
            if settings.AI_ENABLE_SENTIMENT and "sentiment" in analysis:
                from app.models.sentiment import EntrySentiment

                sent = analysis["sentiment"]
                await session.execute(
                    EntrySentiment.__table__.delete().where(EntrySentiment.entry_id == entry_id)  # type: ignore[attr-defined]
                )
                session.add(
                    EntrySentiment(
                        entry_id=entry_id,
                        primary_emotion=sent.get("primary_emotion", "neutral"),
                        secondary_emotion=sent.get("secondary_emotion"),
                        intensity=sent.get("intensity", 5),
                        valence=sent.get("valence", 0.0),
                    )
                )

            # Store summary on entry row
            if settings.AI_ENABLE_SUMMARIZATION and "summary" in analysis:
                from app.models.entry import Entry
                from app.models.sync_stamps import next_stamp

                summary = analysis["summary"][:500] if analysis["summary"] else None
                await session.execute(
                    Entry.__table__.update()  # type: ignore[attr-defined]
                    .where(Entry.id == entry_id)
                    # Bulk UPDATE skips the ORM flush hook: stamp the row
                    # and the content group (summary is part of it) by hand.
                    .values(
                        summary=summary,
                        updated_at=next_stamp(Entry.updated_at),
                        sync_content_at=next_stamp(Entry.updated_at),
                    )
                )

            # Store reflection prompts
            if settings.AI_ENABLE_REFLECTION_PROMPTS and "reflection_prompts" in analysis:
                from app.models.reflection_prompt import EntryPrompt

                await session.execute(
                    EntryPrompt.__table__.delete().where(EntryPrompt.entry_id == entry_id)  # type: ignore[attr-defined]
                )
                for prompt_text in analysis.get("reflection_prompts", [])[:5]:
                    if prompt_text and prompt_text.strip():
                        session.add(
                            EntryPrompt(
                                entry_id=entry_id,
                                prompt_text=prompt_text.strip()[:500],
                            )
                        )

            await session.commit()
        logger.info("Analysis stored for entry %d", entry_id)

    except OllamaServiceError as exc:
        # See _store_embedding: an actionable failure is a one-line warning.
        logger.warning("Analysis skipped for entry %d: %s", entry_id, exc)
    except Exception:
        logger.exception("Analysis failed for entry %d", entry_id)
