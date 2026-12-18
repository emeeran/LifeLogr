"""Business logic for notes."""

import logging
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only, selectinload
from sqlalchemy.sql.expression import Select as Select

from app.core.exceptions import ConflictError, NotFoundError, ValidationError
from app.models.note import Note, NoteFolder, NotePage, NoteTag
from app.models.sync_stamps import next_stamp
from app.schemas.note import (
    FoldersReorder,
    NoteCreate,
    NoteFolderCreate,
    NoteFolderUpdate,
    NotePageCreate,
    NotePageReorderItem,
    NotePageUpdate,
    NotesReorder,
    NoteUpdate,
)
from app.services.hashtag import extract_hashtags, resolve_tag_ids

logger = logging.getLogger(__name__)

BACKLINKS_LIMIT = 50
_LIKE_ESCAPE = "\\"


def _escape_like(value: str) -> str:
    """Escape LIKE wildcards (``%``, ``_``) and the escape char itself."""
    return (
        value.replace(_LIKE_ESCAPE, _LIKE_ESCAPE * 2)
        .replace("%", _LIKE_ESCAPE + "%")
        .replace("_", _LIKE_ESCAPE + "_")
    )


async def lock_note_pages(db: AsyncSession) -> None:
    """Take SQLite's write lock for the rest of this transaction.

    Reads run outside a transaction until the first write, so "is the note
    locked?" checked with a plain read can race a concurrent lock/unlock (an
    autosave landing while the user locks the note). A zero-row UPDATE opens
    the write transaction without touching any row or firing any trigger;
    from then on no other writer can commit, so a check made after it holds
    until this transaction commits. Used by page writes and by note
    encryption, which therefore serialize against each other.
    """
    await db.execute(text("UPDATE note_pages SET id = id WHERE 0"))


async def note_is_encrypted(db: AsyncSession, note_id: int) -> bool:
    """Fresh read of the note's lock flag (bypasses the identity map)."""
    return bool(
        (await db.execute(select(Note.is_encrypted).where(Note.id == note_id))).scalar_one()
    )


async def get_note_or_raise(
    db: AsyncSession, note_id: int, *, include_deleted: bool = False
) -> Note:
    """Return the note by ID, raising :class:`NotFoundError` if it doesn't
    exist — or is soft-deleted, unless ``include_deleted``."""
    stmt = select(Note).where(Note.id == note_id)
    if not include_deleted:
        stmt = stmt.where(Note.is_deleted == False)  # noqa: E712
    note = (await db.execute(stmt)).scalar_one_or_none()
    if not note:
        raise NotFoundError(f"Note {note_id} not found")
    return note


def _note_list_options() -> tuple[Any, ...]:
    """Eager-load tags + every scalar column EXCEPT ``body``.

    Built lazily (per-query) so it doesn't trigger mapper configuration at
    import. ``pages`` is intentionally NOT loaded — each page carries its own
    body and isn't needed for list rows (loaded on demand for the editor).
    """
    return (
        load_only(
            Note.id,
            Note.folder_id,
            Note.parent_note_id,
            Note.title,
            Note.is_pinned,
            Note.color,
            Note.is_encrypted,
            Note.encrypted_at,
            Note.sort_order,
            Note.created_at,
            Note.updated_at,
        ),
        selectinload(Note.tag_associations).selectinload(NoteTag.tag),
    )


class NoteService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    # ── Notes ──────────────────────────────────────────────────────────────

    async def create(self, data: NoteCreate) -> Note:
        """Create a new note.

        Sort order: in a section the user has manually reordered (any note
        ``sort_order >= 1``), new notes append at the end of that order; in a
        never-reordered section every note stays 0 and the recent-first default
        shows the new note on top, exactly as before DND-3.
        """
        max_order = (
            await self.db.execute(
                select(func.coalesce(func.max(Note.sort_order), 0)).where(
                    Note.is_deleted == False,  # noqa: E712
                    Note.folder_id == data.folder_id
                    if data.folder_id is not None
                    else Note.folder_id.is_(None),
                )
            )
        ).scalar_one()
        # A nested note always lives in its parent's notebook — the rail
        # renders one tree per section, so a cross-notebook child could not
        # display under its parent. The parent's notebook wins.
        folder_id = data.folder_id
        if data.parent_note_id is not None:
            parent = await get_note_or_raise(self.db, data.parent_note_id)
            folder_id = parent.folder_id
        elif folder_id is not None:
            await self._get_folder(folder_id)  # 404 for a deleted notebook
        note = Note(
            title=data.title,
            body=data.body,
            folder_id=folder_id,
            parent_note_id=data.parent_note_id,
            is_pinned=data.is_pinned,
            color=data.color,
            sort_order=max_order + 1 if max_order > 0 else 0,
        )
        self.db.add(note)
        await self.db.flush()
        # Tags live in the text: derive from #tokens in the body (the only tag
        # input — the schema exposes no client-side tag list).
        names = extract_hashtags(data.body)
        if names:
            tag_ids = await resolve_tag_ids(self.db, names)
            self.db.add_all([NoteTag(note_id=note.id, tag_id=tid) for tid in tag_ids])
            await self.db.flush()
        await self.db.commit()
        await self.db.refresh(note)
        self._schedule_embedding(note)
        return note

    async def get(self, note_id: int) -> Note:
        """Return a single non-deleted note by ID."""
        return await get_note_or_raise(self.db, note_id)

    async def list_notes(
        self,
        offset: int,
        limit: int,
        folder_id: int | None = None,
        tag_ids: list[int] | None = None,
        is_pinned: bool | None = None,
    ) -> tuple[list[Note], int]:
        """Return paginated notes (pinned-first, then manual order / recently-updated) and total."""
        base_q = select(Note).options(*_note_list_options()).where(Note.is_deleted.is_(False))
        base_q = self._apply_filters(base_q, folder_id, tag_ids, is_pinned)
        count_q = self._apply_filters(
            select(func.count()).select_from(Note).where(Note.is_deleted.is_(False)),
            folder_id,
            tag_ids,
            is_pinned,
        )
        total = (await self.db.execute(count_q)).scalar_one()
        result = await self.db.execute(
            base_q.order_by(Note.is_pinned.desc(), Note.sort_order.asc(), Note.updated_at.desc())
            .offset(offset)
            .limit(limit)
        )
        return list(result.scalars().all()), total

    async def body_snippets(self, note_ids: list[int]) -> dict[int, str]:
        """Server-side ~300-char body snippets (empty for encrypted notes)."""
        if not note_ids:
            return {}
        rows = await self.db.execute(
            select(Note.id, func.substr(Note.body, 1, 300)).where(
                Note.id.in_(note_ids),
                Note.is_encrypted == False,  # noqa: E712
            )
        )
        return {row[0]: (row[1] or "") for row in rows.all()}

    async def update(self, note_id: int, data: NoteUpdate) -> Note:
        """Update note fields and/or tags of an existing note."""
        note = await self.get(note_id)
        # Absent-vs-null PATCH semantics (mood's contract in the entry
        # service, spec §9 ED10): a field the client SENDS as null clears it
        # (``null to clear`` per the schema), an absent field stays
        # untouched. body keeps the `is not None` gate — its column is NOT
        # NULL, and the tag re-derivation + re-embed hooks below key off it.
        if "title" in data.model_fields_set:
            note.title = data.title
        if data.body is not None:
            note.body = data.body
        if data.is_pinned is not None:
            note.is_pinned = data.is_pinned
        if data.color is not None:
            note.color = data.color
        if data.clear_folder:
            note.folder_id = None
        elif data.folder_id is not None:
            if data.folder_id != note.folder_id:
                await self._get_folder(data.folder_id)  # 404 for a deleted notebook
            note.folder_id = data.folder_id
        # Nesting. clear_parent_note wins if both are set; a no-op cycle guard
        # keeps the tree acyclic (can't nest a note under itself or one of its
        # own descendants). Nesting under a note also files it into that
        # note's notebook — the rail renders one tree per section, so a
        # cross-notebook child could not display under its parent.
        if data.clear_parent_note:
            note.parent_note_id = None
        elif data.parent_note_id is not None:
            if data.parent_note_id == note_id:
                raise ValidationError("A note cannot be nested under itself")
            if await self._would_create_note_cycle(note_id, data.parent_note_id):
                raise ValidationError("A note cannot be nested under one of its own children")
            parent = await get_note_or_raise(self.db, data.parent_note_id)
            note.parent_note_id = parent.id
            note.folder_id = parent.folder_id
        elif data.clear_folder or data.folder_id is not None:
            # An explicit notebook move (or un-file) detaches the note: the
            # parent stays behind, so keeping the link would orphan the tree.
            note.parent_note_id = None
        # Tags live in the text: when the body changes, re-derive the note's tags
        # from its #tokens (the body is the source of truth for note tags).
        if data.body is not None:
            desired = set(await resolve_tag_ids(self.db, extract_hashtags(data.body)))
            current = {a.tag_id for a in note.tag_associations}
            to_add = desired - current
            to_remove = current - desired
            if to_add:
                self.db.add_all([NoteTag(note_id=note_id, tag_id=tid) for tid in to_add])
            if to_remove:
                from sqlalchemy import delete

                await self.db.execute(
                    delete(NoteTag).where(NoteTag.note_id == note_id, NoteTag.tag_id.in_(to_remove))
                )
        await self.db.commit()
        await self.db.refresh(note)
        # Re-embed only when the embedded text (title/body) actually changed —
        # a stale vector is worse than none, but re-embedding on a pin/folder
        # toggle just burns a local-model call. Title uses fields_set, not a
        # null check, so an explicit title clear re-embeds too.
        if data.body is not None or "title" in data.model_fields_set:
            self._schedule_embedding(note)
        return note

    async def soft_delete(self, note_id: int) -> None:
        """Mark note as deleted. The FTS soft-delete trigger removes it from notes_fts."""
        note = await self.get(note_id)
        note.is_deleted = True
        note.deleted_at = datetime.now(timezone.utc)
        # Adopt direct children into the trashed note's own parent slot so no
        # note vanishes from the rail because its parent was deleted (the
        # tree only renders children whose parent is live and in-section).
        await self.db.execute(
            update(Note)
            .where(Note.parent_note_id == note_id)
            .values(parent_note_id=note.parent_note_id, updated_at=next_stamp(Note.updated_at))
        )
        await self.db.commit()
        # Best-effort: drop from the vector cache now (ensure_fresh reloads on
        # any divergence anyway, so a miss here self-heals on the next search).
        try:
            from app.services.semantic_cache import get_note_semantic_cache

            get_note_semantic_cache().remove_entry(note_id)
        except Exception:
            logger.warning("Failed to drop note %d from semantic cache", note_id, exc_info=True)

    @staticmethod
    def _schedule_embedding(note: Note) -> None:
        """Queue background embedding generation for a saved plaintext note.

        Fire-and-forget (never blocks or fails the save) and never called for
        encrypted notes: their ``body`` column holds ciphertext, so there is no
        plaintext to embed and a vector derived from pre-encryption content
        would keep the hidden text similarity-searchable.
        """
        if note.is_encrypted:
            return
        try:
            from app.services.enrichment_service import EnrichmentService

            EnrichmentService.schedule_note(note.id, note.title, note.body)
        except Exception:
            logger.warning("Failed to schedule note embedding for note %d", note.id, exc_info=True)

    async def restore(self, note_id: int) -> Note:
        """Un-delete a soft-deleted note (the fts_note_restore trigger re-indexes it)."""
        result = await self.db.execute(select(Note).where(Note.id == note_id))
        note = result.scalar_one_or_none()
        if note is None:
            raise NotFoundError(f"Note {note_id} not found")
        if not note.is_deleted:
            return note  # already live — idempotent
        note.is_deleted = False
        note.deleted_at = None
        await self.db.commit()
        await self.db.refresh(note)
        return note

    async def set_pinned(self, note_id: int, pinned: bool) -> Note:
        """Toggle pin state on a note."""
        note = await self.get(note_id)
        note.is_pinned = pinned
        await self.db.commit()
        await self.db.refresh(note)
        return note

    async def reorder_notes(self, data: NotesReorder) -> int:
        """Set sort_order for the given notes in one commit (DND-3 rail reorder).

        Any unknown/deleted id fails the whole batch with a 404 — the client
        always sends the full ordered section, so a partial apply would leave
        the rail silently wrong.
        """
        order_map = {it.id: it.sort_order for it in data.items}
        rows = (
            (
                await self.db.execute(
                    select(Note).where(
                        Note.id.in_(list(order_map)),
                        Note.is_deleted == False,  # noqa: E712
                    )
                )
            )
            .scalars()
            .all()
        )
        found = {n.id for n in rows}
        missing = sorted(set(order_map) - found)
        if missing:
            raise NotFoundError(f"Notes not found: {', '.join(str(i) for i in missing)}")
        for note in rows:
            note.sort_order = order_map[note.id]
        await self.db.commit()
        return len(rows)

    # ── Sub-pages (EPIM-style page tabs) ────────────────────────────────────

    async def create_page(self, note_id: int, data: NotePageCreate) -> NotePage:
        """Append a new page tab to a note (sort_order = current max + 1)."""
        await self.get(note_id)  # raises NotFoundError if the note doesn't exist
        await lock_note_pages(self.db)
        if await note_is_encrypted(self.db, note_id):
            # Locking encrypts every page with the note's passphrase; a page
            # added now would sit in plaintext inside a locked note.
            await self.db.rollback()
            raise ConflictError("Unlock the note before adding pages.")
        max_order = (
            await self.db.execute(
                select(func.coalesce(func.max(NotePage.sort_order), -1)).where(
                    NotePage.note_id == note_id
                )
            )
        ).scalar_one()
        page = NotePage(
            note_id=note_id,
            title=data.title,
            body=data.body,
            sort_order=max_order + 1,
            color=data.color,
        )
        self.db.add(page)
        await self.db.commit()
        await self.db.refresh(page)
        return page

    async def update_page(self, note_id: int, page_id: int, data: NotePageUpdate) -> NotePage:
        """Patch the mutable fields of one page (scoped to its note)."""
        page = await self._get_page(note_id, page_id)
        if data.body is not None:
            await lock_note_pages(self.db)
            if await note_is_encrypted(self.db, note_id):
                # The stored body is ciphertext; a plaintext write would both
                # leak and corrupt it. Titles stay editable, like the note's.
                await self.db.rollback()
                raise ConflictError("Unlock the note before editing its pages.")
        if data.title is not None:
            page.title = data.title
        if data.body is not None:
            page.body = data.body
        if data.sort_order is not None:
            page.sort_order = data.sort_order
        if data.color is not None:
            page.color = data.color
        await self.db.commit()
        await self.db.refresh(page)
        return page

    async def delete_page(self, note_id: int, page_id: int) -> None:
        """Hard-delete a page row (pages have no trash; the note keeps its other pages)."""
        page = await self._get_page(note_id, page_id)
        await lock_note_pages(self.db)
        if await note_is_encrypted(self.db, note_id):
            # Pages have no trash: deleting one the user can't read would lose
            # it for good. Unlock first, as for adding or editing pages.
            await self.db.rollback()
            raise ConflictError("Unlock the note before deleting its pages.")
        await self.db.delete(page)
        await self.db.commit()

    async def reorder_pages(self, note_id: int, items: list[NotePageReorderItem]) -> None:
        """Set sort_order for the given pages (all scoped to note_id)."""
        await self.get(note_id)
        order_map = {it.id: it.sort_order for it in items}
        rows = (
            (
                await self.db.execute(
                    select(NotePage).where(
                        NotePage.note_id == note_id, NotePage.id.in_(list(order_map))
                    )
                )
            )
            .scalars()
            .all()
        )
        for page in rows:
            page.sort_order = order_map[page.id]
        await self.db.commit()

    async def _get_page(self, note_id: int, page_id: int) -> NotePage:
        result = await self.db.execute(
            select(NotePage).where(NotePage.note_id == note_id, NotePage.id == page_id)
        )
        page = result.scalar_one_or_none()
        if page is None:
            raise NotFoundError(f"Note page {page_id} not found")
        return page

    async def search(self, query: str, offset: int, limit: int) -> tuple[list[Note], int]:
        """Full-text search via FTS5 (ILIKE only when the index is unusable)."""
        from app.core.fts import fts_page_ids

        page = await fts_page_ids(self.db, "notes", query, offset=offset, limit=limit)
        if page is not None:
            note_ids, total = page
            if not note_ids:
                return [], total
            result = await self.db.execute(
                select(Note).options(*_note_list_options()).where(Note.id.in_(note_ids))
            )
            note_map = {n.id: n for n in result.scalars().all()}
            return [note_map[nid] for nid in note_ids if nid in note_map], total

        # FTS index unavailable (triggers missing / corrupt) — ILIKE fallback.
        pattern = f"%{query}%"
        base = (
            select(Note)
            .options(*_note_list_options())
            .where(
                Note.is_deleted == False,  # noqa: E712
                (Note.body.ilike(pattern)) | (Note.title.ilike(pattern)),
            )
        )
        total = (
            await self.db.execute(select(func.count()).select_from(base.subquery()))
        ).scalar_one()
        result = await self.db.execute(
            base.order_by(Note.updated_at.desc()).offset(offset).limit(limit)
        )
        return list(result.scalars().all()), total

    async def backlinks(self, note_id: int, limit: int = BACKLINKS_LIMIT) -> list[Note]:
        """Notes whose body (or any page body) wiki-links to ``note_id``.

        A link is ``[[Title]]`` or the alias form ``[[Title|label]]``, matched
        case-insensitively on the target's trimmed title. Self, soft-deleted
        and encrypted sources are excluded (encrypted bodies are ciphertext).
        Raises :class:`NotFoundError` for a missing/deleted target; an untitled
        target has no link text, so it returns ``[]``.
        """
        target = await get_note_or_raise(self.db, note_id)
        title = (target.title or "").strip()
        if not title:
            return []
        escaped = _escape_like(title)
        plain = f"%[[{escaped}]]%"
        alias = f"%[[{escaped}|%"

        def _links(col: Any) -> Any:
            return col.ilike(plain, escape=_LIKE_ESCAPE) | col.ilike(alias, escape=_LIKE_ESCAPE)

        page_match = (
            select(NotePage.id).where(NotePage.note_id == Note.id, _links(NotePage.body)).exists()
        )
        result = await self.db.execute(
            select(Note)
            .options(*_note_list_options())
            .where(
                Note.id != note_id,
                Note.is_deleted == False,  # noqa: E712
                Note.is_encrypted == False,  # noqa: E712
                _links(Note.body) | page_match,
            )
            .order_by(Note.updated_at.desc(), Note.id.desc())
            .limit(limit)
        )
        return list(result.scalars().all())

    @staticmethod
    def _apply_filters(
        q: Select[Any],
        folder_id: int | None,
        tag_ids: list[int] | None,
        is_pinned: bool | None,
    ) -> Select[Any]:
        """Apply optional filters to a note query. Tag filtering uses a subquery
        (not a join) so a note matching multiple tags isn't double-counted."""
        if folder_id is not None:
            q = q.where(Note.folder_id == folder_id)
        if tag_ids:
            q = q.where(Note.id.in_(select(NoteTag.note_id).where(NoteTag.tag_id.in_(tag_ids))))
        if is_pinned is not None:
            q = q.where(Note.is_pinned == is_pinned)
        return q

    # ── Folders ────────────────────────────────────────────────────────────

    async def list_folders(self) -> list[tuple[Any, int]]:
        """Return non-deleted folders with their live note counts.

        Selects **columns only** plus a correlated scalar-subquery count, in a
        single query. ``NoteFolder.notes`` is ``lazy="selectin"``, so loading full
        folder entities here would eagerly pull every note *with its whole body*
        just to show a folder sidebar — the projection below never touches the
        relationship, so that second query never fires. The returned rows expose
        the same attributes as ``NoteFolder`` (``id``, ``name``, ``parent_id``, …)
        and are typed as ``Any`` for that reason.
        """
        note_count_sq = (
            select(func.count(Note.id))
            .where(
                Note.folder_id == NoteFolder.id,
                Note.is_deleted == False,  # noqa: E712
            )
            .correlate(NoteFolder)
            .scalar_subquery()
        )
        rows = (
            await self.db.execute(
                select(
                    NoteFolder.id,
                    NoteFolder.name,
                    NoteFolder.parent_id,
                    NoteFolder.color,
                    NoteFolder.sort_order,
                    NoteFolder.created_at,
                    NoteFolder.updated_at,
                    func.coalesce(note_count_sq, 0).label("note_count"),
                )
                .where(NoteFolder.is_deleted == False)  # noqa: E712
                .order_by(NoteFolder.sort_order, NoteFolder.name)
            )
        ).all()
        return [(row, int(row.note_count)) for row in rows]

    async def count_notes(self, folder_id: int) -> int:
        """Count non-deleted notes filed directly under ``folder_id``."""
        return int(
            (
                await self.db.execute(
                    select(func.count(Note.id)).where(
                        Note.folder_id == folder_id,
                        Note.is_deleted == False,  # noqa: E712
                    )
                )
            ).scalar_one()
        )

    async def create_folder(self, data: NoteFolderCreate) -> NoteFolder:
        """Create a folder, optionally nested under ``parent_id`` (acyclic guard)."""
        if data.parent_id is not None:
            await self._get_folder(data.parent_id)  # 404 for a deleted notebook
        folder = NoteFolder(
            name=data.name,
            parent_id=data.parent_id,
            color=data.color,
            sort_order=data.sort_order,
        )
        self.db.add(folder)
        await self.db.commit()
        await self.db.refresh(folder)
        return folder

    async def update_folder(self, folder_id: int, data: NoteFolderUpdate) -> NoteFolder:
        """Patch folder fields, including re-parenting (cycle-guarded)."""
        folder = await self._get_folder(folder_id)
        if data.name is not None:
            folder.name = data.name
        if data.color is not None:
            folder.color = data.color
        if data.sort_order is not None:
            folder.sort_order = data.sort_order
        # Re-parenting (nesting). clear_parent wins if both are set. A no-op
        # cycle guard keeps the tree acyclic (can't move a folder into itself
        # or one of its own descendants).
        if data.clear_parent:
            folder.parent_id = None
        elif data.parent_id is not None and not await self._would_create_cycle(
            folder_id, data.parent_id
        ):
            if data.parent_id != folder.parent_id:
                await self._get_folder(data.parent_id)  # 404 for a deleted notebook
            folder.parent_id = data.parent_id
        await self.db.commit()
        await self.db.refresh(folder)
        return folder

    async def _would_create_cycle(self, folder_id: int, new_parent_id: int) -> bool:
        """True if making ``new_parent_id`` the parent of ``folder_id`` would
        create a cycle — i.e. ``folder_id`` is an ancestor of ``new_parent_id``
        (or they are the same folder)."""
        if new_parent_id == folder_id:
            return True
        cur: int | None = new_parent_id
        seen: set[int] = set()
        while cur is not None and cur not in seen:
            if cur == folder_id:
                return True
            seen.add(cur)
            cur = (
                await self.db.execute(select(NoteFolder.parent_id).where(NoteFolder.id == cur))
            ).scalar_one_or_none()
        return False

    async def _would_create_note_cycle(self, note_id: int, new_parent_id: int) -> bool:
        """True if nesting ``note_id`` under ``new_parent_id`` would create a
        cycle — i.e. ``note_id`` sits somewhere in ``new_parent_id``'s own
        ancestor chain (or the two ids are the same note)."""
        cur: int | None = new_parent_id
        seen: set[int] = set()
        while cur is not None and cur not in seen:
            if cur == note_id:
                return True
            seen.add(cur)
            cur = (
                await self.db.execute(select(Note.parent_note_id).where(Note.id == cur))
            ).scalar_one_or_none()
        return False

    async def soft_delete_folder(self, folder_id: int) -> None:
        """Soft-delete a notebook without hiding what was in it.

        Its notes (trashed ones too, so a restore lands somewhere visible) move
        to Unfiled, and its sub-notebooks move up to the deleted notebook's own
        parent. Before, notes kept a folder_id that pointed at a deleted
        notebook, so they showed under neither Unfiled nor any notebook, and
        sub-notebooks vanished from the tree with it. The phone's
        ``notes_folders_delete`` does the same in one transaction.

        ``updated_at`` is bumped explicitly (bulk UPDATEs skip the ORM
        ``onupdate``) so the phone's incremental pull sees every moved row.
        """
        folder = await self._get_folder(folder_id)
        await self.db.execute(
            update(Note)
            .where(Note.folder_id == folder_id)
            .values(folder_id=None, updated_at=next_stamp(Note.updated_at))
        )
        await self.db.execute(
            update(NoteFolder)
            .where(NoteFolder.parent_id == folder_id)
            .values(parent_id=folder.parent_id, updated_at=func.now())
        )
        folder.is_deleted = True
        folder.deleted_at = datetime.now(timezone.utc)
        await self.db.commit()

    async def reorder_folders(self, data: FoldersReorder) -> int:
        """Set sort_order for the given folders in one commit (DND-3 rail reorder).

        One batch instead of N sequential PATCHes; same all-or-nothing rule as
        :meth:`reorder_notes` — an unknown id fails the whole batch.
        """
        order_map = {it.id: it.sort_order for it in data.items}
        rows = (
            (
                await self.db.execute(
                    select(NoteFolder).where(
                        NoteFolder.id.in_(list(order_map)),
                        NoteFolder.is_deleted == False,  # noqa: E712
                    )
                )
            )
            .scalars()
            .all()
        )
        found = {f.id for f in rows}
        missing = sorted(set(order_map) - found)
        if missing:
            raise NotFoundError(f"Note folders not found: {', '.join(str(i) for i in missing)}")
        for folder in rows:
            folder.sort_order = order_map[folder.id]
        await self.db.commit()
        return len(rows)

    async def _get_folder(self, folder_id: int) -> NoteFolder:
        result = await self.db.execute(
            select(NoteFolder).where(
                NoteFolder.id == folder_id,
                NoteFolder.is_deleted == False,  # noqa: E712
            )
        )
        folder = result.scalar_one_or_none()
        if not folder:
            raise NotFoundError(f"Note folder {folder_id} not found")
        return folder

    async def purge_expired_trash(self) -> int:
        """Hard-delete notes soft-deleted past ``TRASH_RETENTION_DAYS``.

        Same contract as the entry/task/event sweeps (wired into the scheduler's
        daily trash purge): retention 0 disables the sweep entirely, notes
        deleted inside the window stay restorable. Set-based — one query for
        the expired ids, explicit child deletes, one commit, then the file
        sweep. FTS needs no manual fixup: the ``fts_note_ad`` trigger removes
        the row from ``notes_fts`` on the hard delete itself (soft delete
        already dropped it via ``fts_note_soft_del``).
        """
        from datetime import timedelta

        from sqlalchemy import delete

        from app.core.config import settings
        from app.models.embedding import NoteEmbedding
        from app.models.note_media import NoteMedia

        if settings.TRASH_RETENTION_DAYS <= 0:
            return 0
        cutoff = datetime.now(timezone.utc) - timedelta(days=settings.TRASH_RETENTION_DAYS)
        result = await self.db.execute(
            select(Note.id).where(Note.is_deleted == True, Note.deleted_at < cutoff)  # noqa: E712
        )
        expired_ids = set(result.scalars().all())
        if not expired_ids:
            return 0

        # Attachment paths must be collected before the rows go — the file
        # sweep runs after the commit, when the rows are already gone.
        media_list = (
            (await self.db.execute(select(NoteMedia).where(NoteMedia.note_id.in_(expired_ids))))
            .scalars()
            .all()
        )
        # Explicit child deletes rather than trusting CASCADE: note_tags /
        # note_pages / note_media / note_embeddings carry CASCADE in the
        # current models, but inline migrations never rebuild tables, so an
        # older schema generation may lack the clause — the exact drift
        # ``EntryService._bulk_delete_children`` defends against. Deleting
        # first is a no-op when the FK does cascade.
        await self.db.execute(delete(NoteTag).where(NoteTag.note_id.in_(expired_ids)))
        await self.db.execute(delete(NotePage).where(NotePage.note_id.in_(expired_ids)))
        await self.db.execute(delete(NoteMedia).where(NoteMedia.note_id.in_(expired_ids)))
        await self.db.execute(delete(NoteEmbedding).where(NoteEmbedding.note_id.in_(expired_ids)))
        await self.db.execute(delete(Note).where(Note.id.in_(expired_ids)))
        await self.db.commit()

        # Files are unlinked only AFTER the commit succeeds (the ordering rule
        # every purge path follows): a failed commit must never leave live
        # rows pointing at missing files. Failures log, never raise.
        from app.services.media_service import MediaService, unlink_media_file

        for media in media_list:
            unlink_media_file(settings.MEDIA_DIR / media.storage_path, context="note media")
            # Cached previews too — a viewable copy of purged content must
            # not outlive the attachment in MEDIA_DIR/thumbs.
            for thumb_path in MediaService.all_thumb_paths(media):
                unlink_media_file(thumb_path, context="note media thumbnail")
        for note_id in expired_ids:
            # Best-effort vector-cache drop (same as soft_delete; the cache
            # self-heals on any divergence, so a miss here is not fatal).
            try:
                from app.services.semantic_cache import get_note_semantic_cache

                get_note_semantic_cache().remove_entry(note_id)
            except Exception:
                logger.warning("Failed to drop note %d from semantic cache", note_id, exc_info=True)
        logger.info("Purged %d expired trash notes", len(expired_ids))
        return len(expired_ids)
