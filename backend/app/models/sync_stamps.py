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


def stamp_column(group: str) -> str:
    """The column holding a field group's last-change stamp."""
    return f"sync_{group}_at"


@event.listens_for(Session, "before_flush")
def _stamp_changed_groups(session: Session, _ctx: Any, _instances: Any) -> None:
    """Stamp each field group whose columns this flush changes."""
    for obj in session.dirty:
        groups = FIELD_GROUPS.get(getattr(obj, "__tablename__", ""))
        if not groups:
            continue
        attrs = inspect(obj).attrs
        for group, columns in groups.items():
            # A group may list a field the model lacks (entries have no
            # is_pinned) — skip those.
            if any(c in attrs and attrs[c].history.has_changes() for c in columns):
                setattr(obj, stamp_column(group), func.now())
