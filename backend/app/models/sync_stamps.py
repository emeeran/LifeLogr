"""Per-field-group change stamps for phone-sync conflict resolution.

When the phone and the desktop both edit a row between syncs, the push
decides per field group: an edit to a group the desktop hasn't touched since
the phone's base always applies, and for a group both sides changed the most
recent edit wins. That needs to know *when the desktop last changed each
group*, not just the row-wide ``updated_at``, so entries and notes carry one
``sync_<group>_at`` column per group.

The stamps are kept by a ``before_flush`` hook on every ORM write, so no
service has to remember them. Bulk ``update()`` / raw SQL writes to these
fields bypass the hook and must set the stamp themselves.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import event, func, inspect
from sqlalchemy.orm import Session

# The synced field groups of each pushable entity. The phone's outbox ops and
# the desktop's push both work at this granularity.
FIELD_GROUPS: dict[str, dict[str, tuple[str, ...]]] = {
    "entries": {
        "content": ("body", "mood", "summary"),
        "meta": ("title", "entry_date"),
        # Encryption state travels as flags: the phone's encrypt/decrypt
        # commands push ciphertext bodies + these flags so both rows converge.
        "flags": (
            "is_pinned",
            "is_deleted",
            "deleted_at",
            "is_encrypted",
            "encrypted_at",
            "encryption_salt",
        ),
    },
    "notes": {
        "content": ("body",),
        "meta": ("title",),
        "flags": (
            "is_pinned",
            "is_deleted",
            "deleted_at",
            "is_encrypted",
            "encrypted_at",
            "encryption_salt",
        ),
    },
}


def next_stamp(previous: Any) -> Any:
    """SQL for "now", but at least one second after ``previous``.

    ``previous`` is the row's current ``updated_at`` — a column (bulk
    UPDATEs) or a value. A row may carry a stamp ahead of wall time (a sync
    re-stamp), and every write must still move past it: a pull cursor or a
    phone's conflict base may already sit at it. Group stamps use the same
    value, so "changed since the phone's base" stays true for them too.
    """
    if isinstance(previous, datetime):
        previous = previous.isoformat(sep=" ")[:19]
    return func.max(func.datetime("now"), func.datetime(previous, "+1 second"))


def stamp_column(group: str) -> str:
    """The column holding a field group's last-change stamp."""
    return f"sync_{group}_at"


@event.listens_for(Session, "before_flush")
def _stamp_changed_groups(session: Session, _ctx: Any, _instances: Any) -> None:
    """Keep the sync stamps of entries and notes current on every ORM write.

    * New rows: every group stamp starts at "now". Databases upgraded in
      place have no column default for these, so the hook sets them.
    * Changed rows: ``updated_at`` and the stamp of each group whose columns
      changed move to :func:`next_stamp` — "now", but at least one second
      past the previous ``updated_at``. A save then never lands at or behind
      a pull cursor or a phone's conflict base that already saw the row (a
      re-stamp may sit ahead of wall time, or two saves may share a second).

    A value the caller set explicitly in this flush is left alone: the sync
    push stamps a group the phone won with the phone's own edit time.
    """
    for obj in session.new:
        groups = FIELD_GROUPS.get(getattr(obj, "__tablename__", ""))
        if not groups:
            continue
        for group in groups:
            if getattr(obj, stamp_column(group), None) is None:
                setattr(obj, stamp_column(group), func.now())
    for obj in session.dirty:
        groups = FIELD_GROUPS.get(getattr(obj, "__tablename__", ""))
        if not groups or not session.is_modified(obj, include_collections=False):
            continue
        attrs = inspect(obj).attrs
        previous = attrs["updated_at"].loaded_value
        stamp = next_stamp(previous) if isinstance(previous, datetime) else func.now()
        for group, columns in groups.items():
            # A group may list a field the model lacks (entries have no
            # is_pinned) — skip those.
            if not any(c in attrs and attrs[c].history.has_changes() for c in columns):
                continue
            if not attrs[stamp_column(group)].history.has_changes():
                setattr(obj, stamp_column(group), stamp)
        if not attrs["updated_at"].history.has_changes():
            obj.updated_at = stamp
