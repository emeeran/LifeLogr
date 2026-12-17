"""EntryPrompt ORM model — AI-generated reflection prompts for entries."""

from __future__ import annotations

from datetime import datetime
from uuid import uuid4

from sqlalchemy import DateTime, ForeignKey, Index, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class EntryPrompt(Base):
    __tablename__ = "entry_prompts"
    __table_args__ = (
        Index("ix_entry_prompts_entry_id", "entry_id"),
        # Keyset-pull ordering (mobile sync): (updated_at, id) index walk.
        Index("ix_entry_prompts_updated", "updated_at", "id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # Mobile-sync identity (docs/design/sync-protocol.md §2): 32-hex, set on
    # insert; legacy rows are backfilled by the boot migration.
    uuid: Mapped[str | None] = mapped_column(
        String(36), default=lambda: uuid4().hex, unique=True, nullable=True
    )
    entry_id: Mapped[int] = mapped_column(ForeignKey("entries.id", ondelete="CASCADE"))
    prompt_text: Mapped[str] = mapped_column(String(500), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    # default= (Python-side) matters for legacy DBs where the column was
    # ALTER-added without a DDL default: ORM inserts then omit the column
    # and would store NULL — invisible to the keyset pull until the next
    # boot's backfill. The Python-side default stamps every insert
    # regardless of the table's DDL shape (PR #28 review).
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=func.now(), server_default=func.now(), onupdate=func.now(), nullable=False
    )
