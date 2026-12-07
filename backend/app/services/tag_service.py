"""Business logic for tags."""

import logging

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError, NotFoundError, ValidationError
from app.models.note import Note, NoteTag
from app.models.tag import EntryTag, Tag
from app.schemas.tag import TagCreate, TagUpdate
from app.services.hashtag import is_hashtag_name, replace_hashtag

logger = logging.getLogger(__name__)


class TagService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def create(self, data: TagCreate) -> Tag:
        """Create a tag; reject duplicate names (case-insensitive)."""
        tag = Tag(name=data.name, parent_id=data.parent_id)
        self.db.add(tag)
        try:
            await self.db.flush()
        except IntegrityError:
            await self.db.rollback()
            raise ConflictError(f"Tag '{data.name}' already exists")
        await self.db.commit()
        await self.db.refresh(tag)
        return tag

    async def get(self, tag_id: int) -> Tag:
        """Return a single tag with children and entry count."""
        result = await self.db.execute(select(Tag).where(Tag.id == tag_id))
        tag = result.scalar_one_or_none()
        if not tag:
            raise NotFoundError(f"Tag {tag_id} not found")
        return tag

    async def list_tree(self, parent_id: int | None = None) -> list[Tag]:
        """Return tag hierarchy; full tree or children of a parent."""
        result = await self.db.execute(
            select(Tag).where(Tag.parent_id == parent_id).order_by(Tag.name)
        )
        return list(result.scalars().all())

    async def children_by_parent(self, parent_ids: list[int]) -> dict[int, list[Tag]]:
        """Direct children of each given tag, in one grouped query, name-ordered.

        Batch counterpart of ``list_tree(tag_id)`` so listing N tags costs one
        query instead of N.
        """
        if not parent_ids:
            return {}
        rows = await self.db.execute(
            select(Tag.parent_id, Tag).where(Tag.parent_id.in_(parent_ids)).order_by(Tag.name)
        )
        children: dict[int, list[Tag]] = {pid: [] for pid in parent_ids}
        for parent_id, tag in rows.all():
            children[int(parent_id)].append(tag)
        return children

    async def entry_counts(self, tag_ids: list[int]) -> dict[int, int]:
        """Non-deleted entry count per given tag, in one GROUP BY query.

        Batch counterpart of ``get_entry_count``; tags with no entries map to 0.
        """
        from app.models.entry import Entry

        if not tag_ids:
            return {}
        rows = await self.db.execute(
            select(EntryTag.tag_id, func.count())
            .join(Entry, Entry.id == EntryTag.entry_id)
            .where(EntryTag.tag_id.in_(tag_ids), Entry.is_deleted == False)  # noqa: E712
            .group_by(EntryTag.tag_id)
        )
        counts = {int(tag_id): int(n) for tag_id, n in rows.all()}
        return {tid: counts.get(tid, 0) for tid in tag_ids}

    async def list_all(self) -> list[Tag]:
        """Every tag, nested or not, name-ordered (the tag manager's view)."""
        result = await self.db.execute(select(Tag).order_by(func.lower(Tag.name)))
        return list(result.scalars().all())

    async def note_counts(self, tag_ids: list[int]) -> dict[int, int]:
        """Non-deleted note count per given tag, in one GROUP BY query."""
        if not tag_ids:
            return {}
        rows = await self.db.execute(
            select(NoteTag.tag_id, func.count())
            .join(Note, Note.id == NoteTag.note_id)
            .where(NoteTag.tag_id.in_(tag_ids), Note.is_deleted == False)  # noqa: E712
            .group_by(NoteTag.tag_id)
        )
        counts = {int(tag_id): int(n) for tag_id, n in rows.all()}
        return {tid: counts.get(tid, 0) for tid in tag_ids}

    async def _linked_notes(self, tag_id: int) -> list[Note]:
        """Every note (trashed included) linked to the tag."""
        rows = await self.db.execute(
            select(Note).join(NoteTag, NoteTag.note_id == Note.id).where(NoteTag.tag_id == tag_id)
        )
        return list(rows.scalars().all())

    async def _rewrite_note_hashtags(self, tag_id: int, old: str, new: str | None) -> None:
        """Keep note bodies in step with a tag change.

        A note's tags are the ``#hashtags`` in its body, re-derived on every
        save — so renaming, merging or deleting a tag without touching the
        text would silently undo itself the next time the note is edited.
        Encrypted bodies are ciphertext and can't be rewritten; their links
        still follow the tag row.
        """
        for note in await self._linked_notes(tag_id):
            if note.is_encrypted:
                logger.warning(
                    "Tag %r changed but note %s is encrypted; its #hashtag text was left as-is",
                    old,
                    note.id,
                )
                continue
            rewritten = replace_hashtag(note.body, old, new)
            if rewritten != note.body:
                note.body = rewritten

    async def _require_free_name(self, name: str, exclude_id: int) -> None:
        """Reject a name another tag already uses (case-insensitive)."""
        clash = await self.db.execute(
            select(Tag.id).where(func.lower(Tag.name) == name.lower(), Tag.id != exclude_id)
        )
        if clash.first() is not None:
            raise ConflictError(f"Tag '{name}' already exists")

    async def rename(self, tag_id: int, data: TagUpdate) -> Tag:
        """Rename a tag; reject duplicate names; rewrite ``#old`` in note bodies."""
        tag = await self.get(tag_id)
        new_name = data.name.strip()
        if not new_name:
            raise ValidationError("Tag name cannot be empty")
        if new_name == tag.name:
            return tag
        await self._require_free_name(new_name, tag_id)
        if await self._linked_notes(tag_id) and not is_hashtag_name(new_name):
            raise ValidationError(
                "This tag is used in notes, where tags are #words: "
                "use only letters, numbers, '-' and '_'"
            )
        old_name = tag.name
        tag.name = new_name
        await self._rewrite_note_hashtags(tag_id, old_name, new_name)
        try:
            await self.db.flush()
        except IntegrityError:
            await self.db.rollback()
            raise ConflictError(f"Tag '{new_name}' already exists")
        await self.db.commit()
        await self.db.refresh(tag)
        return tag

    async def merge(self, source_id: int, target_id: int) -> Tag:
        """Fold ``source`` into ``target``: move every link, then delete source.

        Entries and notes tagged with both keep a single link. Note bodies
        have ``#source`` rewritten to ``#target``; child tags move under the
        target. Deleting the source rows fires the sync tombstone triggers.
        """
        if source_id == target_id:
            raise ValidationError("Cannot merge a tag into itself")
        source = await self.get(source_id)
        target = await self.get(target_id)
        if await self._linked_notes(source_id) and not is_hashtag_name(target.name):
            raise ValidationError(
                f"'{source.name}' is used in notes, where tags are #words; "
                f"'{target.name}' can't be written as one"
            )
        await self._rewrite_note_hashtags(source_id, source.name, target.name)

        entry_have = set(
            (await self.db.execute(select(EntryTag.entry_id).where(EntryTag.tag_id == target_id)))
            .scalars()
            .all()
        )
        entry_move = [
            eid
            for eid in (
                await self.db.execute(select(EntryTag.entry_id).where(EntryTag.tag_id == source_id))
            )
            .scalars()
            .all()
            if eid not in entry_have
        ]
        note_have = set(
            (await self.db.execute(select(NoteTag.note_id).where(NoteTag.tag_id == target_id)))
            .scalars()
            .all()
        )
        note_move = [
            nid
            for nid in (
                await self.db.execute(select(NoteTag.note_id).where(NoteTag.tag_id == source_id))
            )
            .scalars()
            .all()
            if nid not in note_have
        ]
        # Delete-then-insert (not UPDATE tag_id) so the phone sees a tombstone
        # for each old junction row and a fresh row for each new one.
        await self.db.execute(delete(EntryTag).where(EntryTag.tag_id == source_id))
        await self.db.execute(delete(NoteTag).where(NoteTag.tag_id == source_id))
        self.db.add_all([EntryTag(entry_id=eid, tag_id=target_id) for eid in entry_move])
        self.db.add_all([NoteTag(note_id=nid, tag_id=target_id) for nid in note_move])

        children = (await self.db.execute(select(Tag).where(Tag.parent_id == source_id))).scalars()
        for child in children:
            child.parent_id = None if child.id == target_id else target_id
        if target.parent_id == source_id:
            target.parent_id = source.parent_id
        await self.db.flush()
        await self.db.delete(source)
        await self.db.commit()
        await self.db.refresh(target)
        return target

    async def delete(self, tag_id: int) -> None:
        """Delete a tag and every association.

        Notes hold their tags as ``#tag`` text, so the ``#`` is dropped from
        their bodies too; otherwise the tag would reappear the next time one
        of those notes is saved.
        """
        tag = await self.get(tag_id)
        await self._rewrite_note_hashtags(tag_id, tag.name, None)
        await self.db.delete(tag)
        await self.db.commit()

    async def delete_unused(self) -> int:
        """Delete every tag with no entry or note link (trashed items count as
        links, so restoring them stays lossless) and no child tags."""
        has_entry = select(EntryTag.tag_id).where(EntryTag.tag_id == Tag.id).exists()
        has_note = select(NoteTag.tag_id).where(NoteTag.tag_id == Tag.id).exists()
        child = Tag.__table__.alias("child")
        has_child = select(child.c.id).where(child.c.parent_id == Tag.id).exists()
        rows = await self.db.execute(select(Tag).where(~has_entry, ~has_note, ~has_child))
        unused = list(rows.scalars().all())
        for tag in unused:
            await self.db.delete(tag)
        await self.db.commit()
        return len(unused)

    async def get_entry_count(self, tag_id: int) -> int:
        """Return count of non-deleted entries associated with a tag."""
        from app.models.entry import Entry

        result = await self.db.execute(
            select(func.count())
            .select_from(EntryTag)
            .join(Entry, Entry.id == EntryTag.entry_id)
            .where(EntryTag.tag_id == tag_id, Entry.is_deleted == False)  # noqa: E712
        )
        return result.scalar_one()
