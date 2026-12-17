"""EntryEvent ORM model — typed per-entry events (weather today, more later).

Rows come from Diarium ``.diary`` imports: ``Events.Type=0`` is verified
weather (``Content`` like ``"84 / 74 °F"``, ``Tag`` the condition label);
other Type values are unverified vendor enums, carried verbatim as
``kind="unknown:<n>"`` so nothing is dropped and a future re-migration can
re-classify them.
"""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING
from uuid import uuid4

from sqlalchemy import DateTime, ForeignKey, Index, String, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.entry import Entry

# Verified against a real Diarium export's Events.Type values.
KIND_WEATHER = "weather"


def event_kind_for_type(type_value: int | None) -> str:
    """Map a Diarium ``Events.Type`` to our ``kind`` string.

    Type 0 is verified weather; every other value (including NULL) is an
    unverified vendor enum, carried as ``unknown:<n>`` rather than dropped.
    """
    if type_value == 0:
        return KIND_WEATHER
    return f"unknown:{type_value}"


class EntryEvent(Base):
    __tablename__ = "entry_events"
    __table_args__ = (
        Index("ix_entry_events_entry_id", "entry_id"),
        # Keyset-pull ordering (mobile sync): the incremental pull walks
        # (updated_at, id) — keep it an index walk, not a scan+sort per page.
        Index("ix_entry_events_updated", "updated_at", "id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # Mobile-sync identity (docs/design/sync-protocol.md §2): 32-hex, set on
    # insert; legacy rows are backfilled by the boot migration. The pull
    # filter is ``uuid IS NOT NULL``, so without this the phone never sees
    # the row.
    uuid: Mapped[str | None] = mapped_column(
        String(36), default=lambda: uuid4().hex, unique=True, nullable=True
    )
    entry_id: Mapped[int] = mapped_column(
        ForeignKey("entries.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(50), nullable=False)
    content: Mapped[str] = mapped_column(String(500), nullable=False)
    label: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # default= (Python-side) matters for legacy DBs where the column was
    # ALTER-added without a DDL default: ORM inserts then omit the column
    # and would store NULL — invisible to the keyset pull until the next
    # boot's backfill. The Python-side default stamps every insert
    # regardless of the table's DDL shape (PR #28 review).
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=func.now(), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    entry: Mapped["Entry"] = relationship(  # noqa: F821
        back_populates="events"
    )
