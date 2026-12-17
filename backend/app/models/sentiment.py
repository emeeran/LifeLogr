"""EntrySentiment ORM model — AI-detected emotional analysis of entries."""

from __future__ import annotations

from datetime import datetime
from uuid import uuid4

from sqlalchemy import DateTime, Float, ForeignKey, Index, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class EntrySentiment(Base):
    __tablename__ = "entry_sentiments"
    __table_args__ = (
        # Keyset-pull ordering (mobile sync): (updated_at, id) index walk.
        Index("ix_entry_sentiments_updated", "updated_at", "id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # Mobile-sync identity (docs/design/sync-protocol.md §2): 32-hex, set on
    # insert; legacy rows are backfilled by the boot migration.
    uuid: Mapped[str | None] = mapped_column(
        String(36), default=lambda: uuid4().hex, unique=True, nullable=True
    )
    entry_id: Mapped[int] = mapped_column(ForeignKey("entries.id", ondelete="CASCADE"), unique=True)
    primary_emotion: Mapped[str] = mapped_column(String(50), nullable=False)
    secondary_emotion: Mapped[str | None] = mapped_column(String(50), nullable=True)
    intensity: Mapped[int] = mapped_column(Integer, nullable=False)  # 1-10
    valence: Mapped[float] = mapped_column(Float, nullable=False)  # -1.0 to 1.0
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    # default= (Python-side) matters for legacy DBs where the column was
    # ALTER-added without a DDL default: ORM inserts then omit the column
    # and would store NULL — invisible to the keyset pull until the next
    # boot's backfill. The Python-side default stamps every insert
    # regardless of the table's DDL shape (PR #28 review).
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=func.now(), server_default=func.now(), onupdate=func.now(), nullable=False
    )
