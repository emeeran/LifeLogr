"""Tag and EntryTag ORM models."""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING

from uuid import uuid4

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, String, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.entry import Entry
    from app.models.note import NoteTag


class Tag(Base):
    __tablename__ = "tags"

    id: Mapped[int] = mapped_column(primary_key=True)
    # Mobile-sync identity (docs/design/sync-protocol.md §2): 32-hex, set on
    # insert; NULL allowed on legacy rows until the migration backfills.
    uuid: Mapped[str | None] = mapped_column(
        String(36), default=lambda: __import__("uuid").uuid4().hex, unique=True, nullable=True
    )
    name: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    parent_id: Mapped[int | None] = mapped_column(
        ForeignKey("tags.id", ondelete="SET NULL"), nullable=True
    )
    # Diarium Tags.Type=2 ("track mood, weight or other metrics"): a tag whose
    # per-entry state lives in EntryTag.tracking_value. Set only by the Diarium
    # import for now — tracker creation UI is a follow-up.
    is_tracker: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # The mobile-sync pull cursor needs a timestamp on every synced entity;
    # legacy databases already gained these via the boot migration.
    created_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), onupdate=func.now(), nullable=False
    )

    children: Mapped[list["Tag"]] = relationship()
    entry_associations: Mapped[list["EntryTag"]] = relationship(  # noqa: F821
        back_populates="tag", cascade="all, delete-orphan"
    )
    note_associations: Mapped[list["NoteTag"]] = relationship(  # noqa: F821
        back_populates="tag", cascade="all, delete-orphan"
    )


class EntryTag(Base):
    __tablename__ = "entry_tags"
    __table_args__ = (
        UniqueConstraint("entry_id", "tag_id"),
        Index("ix_entry_tags_tag_id", "tag_id"),
        # Keyset-pull ordering: the incremental pull walks (updated_at,
        # entry_id, tag_id) — keep it an index walk, not a scan+sort per page.
        Index("ix_entry_tags_updated", "updated_at", "entry_id", "tag_id"),
    )

    entry_id: Mapped[int] = mapped_column(
        ForeignKey("entries.id", ondelete="CASCADE"), primary_key=True
    )
    tag_id: Mapped[int] = mapped_column(ForeignKey("tags.id", ondelete="CASCADE"), primary_key=True)
    uuid: Mapped[str | None] = mapped_column(
        String(36), default=lambda: uuid4().hex, unique=True, nullable=True
    )
    # Verbatim tracker reading for this (entry, tracker-tag) pair — imported
    # from Diarium's EntryTags.TrackingValue. Values in the wild are strings
    # of unknown shape ("84/74", "true", "1.5kg"), so stored as-is and parsed
    # at read time; never guess a parser at import.
    tracking_value: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # Mobile-sync pull cursor: without updated_at every pull re-sent the
    # first 50 rows by id and the cursor never advanced, so rows past id 50
    # never reached the phone. Junction rows are insert/delete only, so the
    # onupdate half stays inert — kept for the shared timestamp pattern.
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.now(), onupdate=func.now(), nullable=False
    )

    entry: Mapped["Entry"] = relationship(back_populates="tag_associations")  # noqa: F821
    tag: Mapped["Tag"] = relationship(back_populates="entry_associations", lazy="selectin")
