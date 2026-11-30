"""Enrichment privacy seam — a queued task must never write to an encrypted row.

``EnrichmentService.schedule`` captures the *plaintext* body when the entry is
saved; the task can then sit on ``_enrichment_semaphore`` for a long time (a
bulk import queues dozens of jobs behind 3 slots). If the user encrypts,
soft-deletes or purges the entry in the meantime, the queued task must bail
out before writing plaintext-derived embeddings / summaries / prompts onto the
row — the app invariant is "never enrich encrypted entries".

The backfill sweep already filtered ``~Entry.is_encrypted``; these tests pin
the same guard on the post-save path, plus the search-side filter that keeps a
raced vector from ever ranking.
"""

from __future__ import annotations

from datetime import date
from unittest.mock import AsyncMock, patch

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.embedding import EntryEmbedding, NoteEmbedding
from app.models.entry import Entry
from app.models.note import Note
from app.models.reflection_prompt import EntryPrompt
from app.models.sentiment import EntrySentiment
from app.services import enrichment_service as enrich
from app.services.search_service import SearchService


async def _entry(db_session: AsyncSession, **kw) -> Entry:
    fields: dict[str, object] = {
        "entry_date": date(2026, 4, 1),
        "title": "queued task",
        "body": "plaintext body",
    }
    fields.update(kw)
    entry = Entry(**fields)  # type: ignore[arg-type]
    db_session.add(entry)
    await db_session.commit()
    await db_session.refresh(entry)
    return entry


class _FakeOllama:
    """Duck-typed OllamaService stand-in — no network, deterministic output."""

    async def embed(self, text: str) -> list[float]:
        return [1.0, 0.0]

    async def analyze_entry(self, text: str) -> dict[str, object]:
        return {
            "sentiment": {"primary_emotion": "joy", "intensity": 5, "valence": 1.0},
            "summary": "plaintext-derived summary",
            "reflection_prompts": ["plaintext-derived prompt"],
        }


class TestEmbeddingGuard:
    async def test_encrypted_entry_gets_no_embedding(self, db_session: AsyncSession):
        entry = await _entry(db_session)
        # The task was scheduled with the plaintext body; the user encrypted
        # the entry while it waited on the semaphore.
        entry.is_encrypted = True
        await db_session.commit()

        await enrich._generate_embedding(entry.id, "plaintext body", _FakeOllama())  # type: ignore[arg-type]

        assert (await db_session.execute(select(EntryEmbedding))).scalars().all() == []

    async def test_soft_deleted_entry_gets_no_embedding(self, db_session: AsyncSession):
        entry = await _entry(db_session)
        entry.is_deleted = True
        await db_session.commit()

        await enrich._generate_embedding(entry.id, "plaintext body", _FakeOllama())  # type: ignore[arg-type]

        assert (await db_session.execute(select(EntryEmbedding))).scalars().all() == []

    async def test_purged_entry_is_skipped_cleanly(self, db_session: AsyncSession):
        """Row gone entirely: skip instead of dying on a dangling FK insert."""
        entry = await _entry(db_session)
        entry_id = entry.id
        await db_session.delete(entry)
        await db_session.commit()

        await enrich._generate_embedding(entry_id, "plaintext body", _FakeOllama())  # type: ignore[arg-type]

        assert (await db_session.execute(select(EntryEmbedding))).scalars().all() == []

    async def test_encrypted_note_gets_no_embedding(self, db_session: AsyncSession):
        note = Note(title="n", body="secret note body")
        db_session.add(note)
        await db_session.commit()
        note.is_encrypted = True
        await db_session.commit()

        await enrich._generate_note_embedding(note.id, "secret note body", _FakeOllama())  # type: ignore[arg-type]

        assert (await db_session.execute(select(NoteEmbedding))).scalars().all() == []

    async def test_live_entry_still_gets_its_embedding(self, db_session: AsyncSession):
        """Control: the guard must not break the ordinary post-save path."""
        entry = await _entry(db_session)

        await enrich._generate_embedding(entry.id, "plaintext body", _FakeOllama())  # type: ignore[arg-type]

        rows = (await db_session.execute(select(EntryEmbedding))).scalars().all()
        assert [r.entry_id for r in rows] == [entry.id]


class TestAnalysisGuard:
    async def test_encrypted_entry_gets_no_analysis(self, db_session: AsyncSession, monkeypatch):
        monkeypatch.setattr(settings, "AI_ENABLE_SENTIMENT", True)
        monkeypatch.setattr(settings, "AI_ENABLE_SUMMARIZATION", True)
        monkeypatch.setattr(settings, "AI_ENABLE_REFLECTION_PROMPTS", True)
        entry = await _entry(db_session)
        entry.is_encrypted = True
        await db_session.commit()

        await enrich._analyze_entry(entry.id, "plaintext body", _FakeOllama())  # type: ignore[arg-type]

        assert (await db_session.execute(select(EntrySentiment))).scalars().all() == []
        assert (await db_session.execute(select(EntryPrompt))).scalars().all() == []
        await db_session.refresh(entry)
        assert entry.summary is None

    async def test_live_entry_still_gets_its_analysis(self, db_session: AsyncSession, monkeypatch):
        monkeypatch.setattr(settings, "AI_ENABLE_SENTIMENT", True)
        monkeypatch.setattr(settings, "AI_ENABLE_SUMMARIZATION", True)
        monkeypatch.setattr(settings, "AI_ENABLE_REFLECTION_PROMPTS", True)
        entry = await _entry(db_session)

        await enrich._analyze_entry(entry.id, "plaintext body", _FakeOllama())  # type: ignore[arg-type]

        await db_session.refresh(entry)
        assert entry.summary == "plaintext-derived summary"
        assert (await db_session.execute(select(EntrySentiment))).scalars().all() != []


class TestSearchExcludesEncrypted:
    async def test_semantic_search_ignores_raced_embedding(self, db_session: AsyncSession) -> None:
        """An encrypted entry with a leftover vector must not rank.

        Encryption normally drops the embedding row; this simulates the race
        the enrichment guard closes — the vector exists (written by a task
        that raced the encrypt), and search must still not return the entry.
        """
        plain = await _entry(db_session, title="plain", body="visible words")
        enc = await _entry(db_session, title="enc", body="hidden words")
        enc.is_encrypted = True
        db_session.add_all(
            [
                EntryEmbedding(
                    entry_id=plain.id,
                    embedding="[1.0, 0.0]",
                    model_name=settings.OLLAMA_EMBED_MODEL,
                ),
                # Raced vector on the now-encrypted row.
                EntryEmbedding(
                    entry_id=enc.id, embedding="[1.0, 0.0]", model_name=settings.OLLAMA_EMBED_MODEL
                ),
            ]
        )
        await db_session.commit()

        from app.services import ollama_service

        with patch.object(
            ollama_service.OllamaService,
            "embed",
            new_callable=AsyncMock,
            return_value=[1.0, 0.0],
        ):
            items, _total = await SearchService(db_session)._semantic_search(
                "visible words", None, None, None, None, 0, 20
            )

        ids = [i.id for i in items]
        assert enc.id not in ids
        assert plain.id in ids
