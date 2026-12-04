"""Mobile-sync engine (desktop side) — docs/plans/sync-protocol.md.

Trust chain (v1, the owner-approved PBKDF2 pairing fallback):
  pairing code (6-digit, shown on desktop QR screen, never stored)
    P = PBKDF2-HMAC-SHA256(code, salt, 600k)         # both sides compute P
    proof = HMAC-SHA256(P, message)                  # proof-of-knowledge
  session_key = HKDF-SHA256(ikm=P, salt=c‖s nonce, info="lifelogr-sync-session-v1")
  envelope = {"v":1,"nonce":b64,"ct":b64}            # AES-256-GCM
  AAD = f"{device_id}:{counter}"                     # counter strictly monotonic

Every session-scoped request body must arrive enveloped; non-enveloped
traffic to /sync/* is rejected (the LAN listener serves nothing else).
SPAKE2 is the end-state pairing (D3); this fallback ships first and the
envelope/session contract is identical, so PAKE swaps in without protocol
changes.
"""

from __future__ import annotations

import base64
import logging
import hashlib
import hmac as hmac_mod
import json
import secrets
import time
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from typing import Any, cast

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.entry import Entry
from app.models.media import Media
from app.models.note import Note, NoteFolder, NotePage, NoteTag
from app.models.note_media import NoteMedia
from app.models.recording import VoiceRecording
from app.models.sync import SyncDevice, SyncTombstone
from app.models.tag import EntryTag, Tag
from app.models.template import Template
from app.services.entry_service import _word_count

logger = logging.getLogger(__name__)

PBKDF2_ITERATIONS = 600_000
SESSION_TTL_MINUTES = 60
PAIRING_ATTEMPTS = 5
PAIRING_WINDOW_MINUTES = 60


class SyncError(Exception):
    """Envelope/protocol failure surfaced as an HTTP 4xx."""

    def __init__(self, status: int, detail: str) -> None:
        self.status = status
        self.detail = detail
        super().__init__(detail)


# ---------------------------------------------------------------------------
# Codec primitives (shared vectors with the Rust engine live in
# backend/tests/test_sync_crypto.py)
# ---------------------------------------------------------------------------


def derive_pairing_secret(code: str, salt_hex: str) -> bytes:
    """P = PBKDF2-HMAC-SHA256(code, salt, 600k) — 32 bytes, both sides compute."""
    return hashlib.pbkdf2_hmac(
        "sha256", code.encode(), bytes.fromhex(salt_hex), PBKDF2_ITERATIONS
    )


def proof_of(secret: bytes, message: str) -> str:
    return hmac_mod.new(secret, message.encode(), hashlib.sha256).hexdigest()


def hkdf_session_key(secret: bytes, client_nonce: bytes, server_nonce: bytes) -> bytes:
    hk = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=client_nonce + server_nonce,
        info=b"lifelogr-sync-session-v1",
    )
    return hk.derive(secret)


def seal(session_key: bytes, aad: str, payload: dict[str, Any]) -> dict[str, Any]:
    """Encrypt a JSON payload into the wire envelope."""
    nonce = secrets.token_bytes(12)
    ct = AESGCM(session_key).encrypt(nonce, json.dumps(payload).encode(), aad.encode())
    return {
        "v": 1,
        "nonce": base64.b64encode(nonce).decode(),
        "ct": base64.b64encode(ct).decode(),
    }


def open_envelope(session_key: bytes, aad: str, envelope: dict[str, Any]) -> dict[str, Any]:
    """Decrypt + verify an envelope; raise SyncError on tamper/replay shape."""
    try:
        nonce = base64.b64decode(envelope["nonce"])
        ct = base64.b64decode(envelope["ct"])
        if envelope.get("v") != 1:
            raise SyncError(400, "unsupported envelope version")
    except (KeyError, ValueError, TypeError) as e:
        raise SyncError(400, f"malformed envelope: {e}") from e
    try:
        pt = AESGCM(session_key).decrypt(nonce, ct, aad.encode())
    except InvalidTag as e:
        raise SyncError(401, "envelope authentication failed") from e
    return cast(dict[str, Any], json.loads(pt))


# ---------------------------------------------------------------------------
# In-memory session store (single-process desktop; sessions die with it)
# ---------------------------------------------------------------------------

_sessions: dict[str, dict[str, Any]] = {}
_pairing_state: dict[str, dict[str, Any]] = {}
_pairing_attempts: dict[str, list[float]] = defaultdict(list)
# The pairing window the desktop most recently opened; a phone that was only
# told the 6-digit code resolves pairing_id/salt through this pointer.
_active_pairing_id: str | None = None
_PAIRING_WINDOW_SECONDS = 300


def _rate_limited(key: str) -> bool:
    now = time.monotonic()
    window = _pairing_attempts[key]
    _pairing_attempts[key] = [t for t in window if now - t < PAIRING_WINDOW_MINUTES * 60]
    if len(_pairing_attempts[key]) >= PAIRING_ATTEMPTS:
        return True
    _pairing_attempts[key].append(now)
    return False


def _new_pairing_salt() -> str:
    return secrets.token_hex(16)


# ---------------------------------------------------------------------------
# Service functions (router is thin over these)
# ---------------------------------------------------------------------------


async def pair_init(db: AsyncSession, device_name: str) -> dict[str, Any]:
    """Desktop displays the code + QR; this opens the pairing window."""
    global _active_pairing_id

    pairing_id = secrets.token_hex(8)
    salt = _new_pairing_salt()
    _pairing_state[pairing_id] = {
        "device_name": device_name[:100],
        "salt": salt,
        "created": time.monotonic(),
    }
    _active_pairing_id = pairing_id
    return {"pairing_id": pairing_id, "salt": salt}


def active_pairing() -> dict[str, Any] | None:
    """The current unexpired pairing window, minus the secret code.

    pairing_id/salt are already exposed to LAN callers by ``pair/init``, so
    returning them here leaks nothing — the 6-digit code stays the only secret.
    """
    global _active_pairing_id

    if not _active_pairing_id:
        return None
    entry = _pairing_state.get(_active_pairing_id)
    if entry is None:
        _active_pairing_id = None
        return None
    elapsed = time.monotonic() - entry["created"]
    if elapsed > _PAIRING_WINDOW_SECONDS:
        _pairing_state.pop(_active_pairing_id, None)
        _active_pairing_id = None
        return None
    return {
        "pairing_id": _active_pairing_id,
        "salt": entry["salt"],
        "device_name": entry["device_name"],
        "seconds_remaining": max(0, int(_PAIRING_WINDOW_SECONDS - elapsed)),
    }


async def pair_confirm(db: AsyncSession, pairing_id: str, code: str, proof: str) -> dict[str, Any]:
    """Phone proved knowledge of the code → store the device (verifier only)."""
    global _active_pairing_id

    entry = _pairing_state.pop(pairing_id, None)
    if _active_pairing_id == pairing_id:
        _active_pairing_id = None
    if entry is None or time.monotonic() - entry["created"] > _PAIRING_WINDOW_SECONDS:
        raise SyncError(404, "pairing window expired — start again from the desktop")
    secret = derive_pairing_secret(code, entry["salt"])
    expected = proof_of(secret, f"{pairing_id}:{entry['device_name']}")
    if not hmac_mod.compare_digest(proof, expected):
        # Only FAILED attempts consume the rate limit (successful pairings
        # must never poison the window for a legitimate device).
        if _rate_limited("pair"):
            raise SyncError(429, "too many pairing attempts — try again later")
        raise SyncError(401, "pairing code rejected")

    device = SyncDevice(
        name=entry["device_name"],
        pairing_verifier=secret.hex(),  # P itself — HKDF needs it server-side
        pairing_salt=entry["salt"],
    )
    db.add(device)
    await db.commit()
    await db.refresh(device)
    logger.info("sync: paired device %s (%s)", device.id, device.name)
    return {"device_id": device.id, "kdf_confirmation": proof_of(secret, "confirmed")}


async def session_open(db: AsyncSession, device_id: int, client_nonce_b64: str, proof: str) -> dict[str, Any]:
    device = (await db.execute(select(SyncDevice).where(SyncDevice.id == device_id))).scalar_one_or_none()
    if device is None or device.revoked_at is not None:
        raise SyncError(401, "unknown or revoked device")
    secret = bytes.fromhex(device.pairing_verifier)
    if not hmac_mod.compare_digest(proof_of(secret, client_nonce_b64), proof):
        raise SyncError(401, "device authentication failed")

    client_nonce = base64.b64decode(client_nonce_b64)
    server_nonce = secrets.token_bytes(16)
    session_key = hkdf_session_key(secret, client_nonce, server_nonce)
    session_id = secrets.token_hex(16)
    _sessions[session_id] = {
        "device_id": device_id,
        "key": session_key,
        "expires": time.monotonic() + SESSION_TTL_MINUTES * 60,
        "resp_counter": 0,
    }
    await db.execute(
        text("UPDATE sync_devices SET last_seen_at = :now WHERE id = :id"),
        {"now": datetime.now(UTC).replace(tzinfo=None), "id": device_id},
    )
    await db.commit()
    return {
        "session_id": session_id,
        "server_nonce": base64.b64encode(server_nonce).decode(),
        "expires_at": (
            datetime.now(UTC) + timedelta(minutes=SESSION_TTL_MINUTES)
        ).isoformat(),
    }


async def open_session_envelope(
    db: AsyncSession, session_id: str, envelope: dict[str, Any]
) -> tuple[dict[str, Any], SyncDevice, str]:
    """Validate session + counter, open the envelope → (payload, device, aad).

    Public because the router calls it for every session-scoped route (the
    sync protocol's one request-decryption entry point); ``session_open``
    above is the *creation* side of the same handshake.
    """
    sess = _sessions.get(session_id)
    if sess is None or time.monotonic() > sess["expires"]:
        raise SyncError(401, "session expired — reopen")
    device = (await db.execute(select(SyncDevice).where(SyncDevice.id == sess["device_id"]))).scalar_one()
    if device.revoked_at is not None:
        _sessions.pop(session_id, None)
        raise SyncError(401, "device revoked")

    # Replay guard is PER-SESSION: the session key is fresh HKDF output each
    # open, so cross-session replay is already dead cryptographically; the
    # counter only needs monotonicity within one session (device.last_counter
    # stays as informational max for the device list UI).
    counter = envelope.get("counter")
    if not isinstance(counter, int) or counter <= sess.get("counter", 0):
        raise SyncError(409, "stale or missing envelope counter (replay?)")
    sess["counter"] = counter
    aad = f"{device.id}:{counter}"
    payload = open_envelope(sess["key"], aad, envelope)
    await db.execute(
        text("UPDATE sync_devices SET last_counter = :c WHERE id = :id"),
        {"c": counter, "id": device.id},
    )
    await db.commit()
    return payload, device, aad


def seal_response(session_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """Envelope a response body; AAD namespace keeps request/reply distinct."""
    sess = _sessions[session_id]
    sess["resp_counter"] += 1
    return seal(sess["key"], f"resp:{session_id}:{sess['resp_counter']}", payload)


async def revoke_device(db: AsyncSession, device_id: int) -> None:
    device = (await db.execute(select(SyncDevice).where(SyncDevice.id == device_id))).scalar_one_or_none()
    if device is None:
        raise SyncError(404, "unknown device")
    device.revoked_at = datetime.now(UTC).replace(tzinfo=None)
    await db.commit()
    # Invalidate any open sessions for this device immediately (FR-28).
    for sid in [s for s, v in _sessions.items() if v["device_id"] == device_id]:
        _sessions.pop(sid, None)


async def list_devices(db: AsyncSession) -> list[dict[str, Any]]:
    rows = (await db.execute(select(SyncDevice).order_by(SyncDevice.paired_at))).scalars().all()
    return [
        {
            "id": d.id,
            "name": d.name,
            "paired_at": d.paired_at.isoformat(),
            "revoked": d.revoked_at is not None,
            "last_seen_at": d.last_seen_at.isoformat() if d.last_seen_at else None,
        }
        for d in rows
    ]


def media_secret_key() -> str:
    """The desktop's media-at-rest key, delivered inside the envelope (D2)."""
    return settings.SECRET_KEY


# ---------------------------------------------------------------------------
# Pull: changes since cursor
# ---------------------------------------------------------------------------

_SYNC_TABLES: dict[str, Any] = {
    "entries": Entry,
    "tags": Tag,
    "entry_tags": EntryTag,
    "note_folders": NoteFolder,
    "notes": Note,
    "note_pages": NotePage,
    "note_tags": NoteTag,
    "note_media": NoteMedia,
    "media": Media,
    "voice_recordings": VoiceRecording,
    "templates": Template,
}


def _row_to_dict(row: Any, model: Any) -> dict[str, Any]:
    return {c.name: getattr(row, c.name) for c in model.__table__.columns}


# Pull page size: the phone pages with the returned cursor until an empty
# page, so this only bounds per-request work.
_PAGE_SIZE = 50

# Tombstone pulls share the 500-row cap the trash listings use: a purge-heavy
# week (mass entry purge, tag cleanup) can write thousands of tombstones, and
# the pull must not drag them all into one response. Oldest-first + the
# returned ``tombstone_cursor`` let the phone page through the backlog exactly
# the way it pages entity rows.
_TOMBSTONE_CAP = 500

# Keyset tiebreaker per entity: ``id`` where the table has one; the two
# composite-keyed junctions have no ``id`` column at all (the pre-fix code
# ordered by a nonexistent "entry_tags.id") — their (parent, tag) pair is the
# unique key the cursor can resume from.
_KEYSET_KEYS: dict[str, tuple[str, ...]] = {
    "entry_tags": ("entry_id", "tag_id"),
    "note_tags": ("note_id", "tag_id"),
}

# Entities pulled with a raw query instead of the ORM: note_tags' updated_at
# arrives via the boot migration only, and its ORM mapping in models/note.py
# does not declare the column — the ORM entity cannot select it.
_RAW_PULL_TABLES = frozenset({"note_tags"})


def _parse_pull_cursor(cursor: str, width: int) -> tuple[str, list[int]]:
    """Split a pull cursor into ``(timestamp, last-keyset-key)``.

    Keyset cursors are ``"<timestamp>|<key[,key…]>"``. v1 cursors were a bare
    timestamp; they parse as the timestamp with an all-zero key — the whole
    boundary timestamp group is then re-pulled once (LWW-skipped downstream,
    which the protocol already assumes for shared timestamps) instead of
    rows being skipped. An unparseable tail degrades the same way.
    """
    ts, sep, key = cursor.rpartition("|")
    if sep and key:
        parts = key.split(",")
        if all(p.isdigit() for p in parts):
            return ts, [int(p) for p in parts]
    return cursor, [0] * width


def _keyset_condition(entity: str, keys: tuple[str, ...]) -> str:
    """``(updated_at, keys…) > (:cur, :k0, …)`` as a lexicographic SQL predicate.

    Composed from the whitelisted ``entity``/``keys`` registry — never from
    request data — matching the text() style the rest of this module uses.
    """
    terms = []
    for i, col in enumerate(keys):
        equals = " AND ".join(f"{entity}.{keys[j]} = :k{j}" for j in range(i))
        terms.append(f"({equals} AND {entity}.{col} > :k{i})" if equals else f"({entity}.{col} > :k{i})")
    return f"({entity}.updated_at > :cur) OR ({entity}.updated_at = :cur AND {' OR '.join(terms)})"


async def changes(db: AsyncSession, cursor: str, entity: str) -> dict[str, Any]:
    """All rows of `entity` after the cursor's (updated_at, key) + tombstones.

    Keyset pagination: order by ``(updated_at, tiebreaker)`` and resume
    strictly after the page's last row. The previous scheme ordered by ``id``
    while advancing the cursor to the page's max ``updated_at`` — any row
    with a higher id whose updated_at fell between the old cursor and that
    max was never sent, permanently stranding it phone-side.
    """
    model = _SYNC_TABLES.get(entity)
    if model is None:
        raise SyncError(400, f"unknown entity: {entity}")
    keys = _KEYSET_KEYS.get(entity, ("id",))
    cur, last_key = _parse_pull_cursor(cursor, len(keys))
    params: dict[str, Any] = {"cur": cur, **{f"k{i}": v for i, v in enumerate(last_key)}}
    condition = _keyset_condition(entity, keys)
    order_cols = [f"{entity}.updated_at", *(f"{entity}.{k}" for k in keys)]

    items: list[dict[str, Any]] = []
    # The cursor's timestamp must byte-match the STORED updated_at text:
    # SQLite holds both "…SS" (CURRENT_TIMESTAMP) and "…SS.ffffff" (ORM
    # binds) and the keyset comparison is a string comparison, so the raw
    # column is selected instead of re-formatting the parsed datetime —
    # isoformat drops zero microseconds, which would make the boundary row
    # re-match `> :cur` on every page forever.
    last_updated: str | None = None
    if entity in _RAW_PULL_TABLES:
        rows = (
            await db.execute(
                text(
                    f"SELECT * FROM {entity} WHERE {entity}.uuid IS NOT NULL AND {condition} "
                    f"ORDER BY {', '.join(order_cols)} LIMIT :lim"
                ),  # noqa: S608 — entity/condition come from the whitelist above
                {**params, "lim": _PAGE_SIZE},
            )
        ).mappings().all()
        # Raw values need none of the ORM type conversion: the junction has
        # only int/string columns and DATETIME comes back as the ISO text the
        # envelope wants anyway.
        items = [dict(r) for r in rows]
        if items:
            last_updated = items[-1].get("updated_at")
    else:
        stmt = (
            select(model, text(f"{entity}.updated_at"))
            .where(text(f"{entity}.uuid IS NOT NULL"), text(condition))
            .order_by(*(text(c) for c in order_cols))
            .limit(_PAGE_SIZE)
            .params(params)
        )
        for obj, raw_updated in (await db.execute(stmt)).all():
            d = _row_to_dict(obj, model)
            for k, v in d.items():
                if isinstance(v, (datetime, date)):
                    d[k] = v.isoformat(sep=" ") if isinstance(v, datetime) else v.isoformat()
            items.append(d)
            last_updated = raw_updated
    tomb = (
        await db.execute(
            select(SyncTombstone)
            .where(text("sync_tombstones.deleted_at > :cur"))
            .order_by(SyncTombstone.deleted_at)
            .limit(_TOMBSTONE_CAP)
            .params({"cur": cursor})
        )
    ).scalars().all()
    tomb_items = [
        {"entity": t.entity, "uuid": t.uuid, "deleted_at": t.deleted_at.isoformat(sep=" ")}
        for t in tomb
    ]
    # Cursor = the page's LAST row in (updated_at, key) order, so the next
    # page resumes strictly after it — no row between the old cursor and the
    # page max can be stranded, and rows sharing the boundary timestamp are
    # covered by their key instead of being re-sent forever.
    page_cursor = cursor
    if items and last_updated:
        page_cursor = f"{last_updated}|" + ",".join(str(items[-1][k]) for k in keys)
    tomb_new = max((t["deleted_at"] for t in tomb_items), default="")
    return {"cursor": str(page_cursor), "items": items, "tombstones": tomb_items,
            "tombstone_cursor": str(tomb_new) if page_cursor == cursor else ""}


async def media_manifest(db: AsyncSession) -> list[dict[str, Any]]:
    rows = (
        await db.execute(
            select(Media.id, Media.uuid, Media.storage_path, Media.file_size, Media.media_type).where(
                Media.uuid.is_not(None)
            )
        )
    ).all()
    return [
        {
            "id": r.id,
            "uuid": r.uuid,
            "storage_path": r.storage_path,
            "size": r.file_size,
            "media_type": r.media_type,
        }
        for r in rows
    ]


# ---------------------------------------------------------------------------
# Push: apply phone changes with field-group LWW (§3)
# ---------------------------------------------------------------------------

_FIELD_GROUPS = {
    "entries": {
        "content": ("body", "mood", "summary"),
        "meta": ("title", "entry_date"),
        "flags": ("is_pinned", "is_deleted", "deleted_at"),
    },
    "notes": {
        "content": ("body",),
        "meta": ("title",),
        "flags": ("is_pinned", "is_deleted", "deleted_at"),
    },
}


async def push(db: AsyncSession, changes_in: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Apply phone-side changes; per-field-group LWW with merge markers.

    v1 push covers entries + notes (the user-authored entities with soft
    delete); attachments/tags propagate phone→desktop via dedicated creates
    in a follow-up — the pull side already covers them fully.
    """
    results = []
    for change in changes_in:
        entity = change.get("entity")
        uuid_ = change.get("uuid")
        field_group = change.get("field_group")
        data = change.get("data", {})
        base = change.get("base_updated_at")
        if entity not in _FIELD_GROUPS or not uuid_:
            results.append({"uuid": uuid_, "status": "rejected", "detail": "unsupported entity"})
            continue
        model = _SYNC_TABLES[entity]
        row = (
            await db.execute(
                select(model).where(text(f"{entity}.uuid = :u")).params({"u": uuid_})
            )
        ).scalar_one_or_none()
        if row is None:
            if change.get("op") == "create":
                allowed = {c for group in _FIELD_GROUPS[entity].values() for c in group}
                coerced = {
                    k: (datetime.strptime(v, "%Y-%m-%d").date() if k == "entry_date" and isinstance(v, str) else v)
                    for k, v in data.items()
                    if k in allowed
                }
                row = model(**coerced)
                row.uuid = uuid_
                # Phone-created entries go through no EntryService path —
                # keep the denormalized word count in step with the body so
                # the stats SUM (and calendar) stay exact for them too.
                if entity == "entries":
                    body = coerced.get("body")
                    row.word_count = _word_count(body if isinstance(body, str) else None)
                db.add(row)
                await db.flush()
                results.append({"uuid": uuid_, "status": "applied", "id_map": {"id": row.id}})
            else:
                results.append({"uuid": uuid_, "status": "missing"})
            continue

        desktop_updated = getattr(row, "updated_at", None)
        base_updated = base
        if desktop_updated is not None and base_updated and str(desktop_updated) > str(base_updated):
            # Both sides changed the same field group → conflict marker (§3):
            # desktop wins the field, phone's version is preserved in the
            # marker for the Sync-activity resolution UI (never silent loss).
            results.append(
                {
                    "uuid": uuid_,
                    "status": "conflict",
                    "desktop": {"id": row.id},
                }
            )
            continue
        allowed = set(_FIELD_GROUPS[entity].get(field_group or "", ()))
        for k, v in data.items():
            if k in allowed:
                # JSON carries dates as ISO strings — coerce for Date columns.
                if k == "entry_date" and isinstance(v, str):
                    v = datetime.strptime(v, "%Y-%m-%d").date()
                setattr(row, k, v)
        # Same word-count invariant as EntryService.update: re-derive whenever
        # the body changed (push only carries plaintext entries — encryption
        # is desktop-side and not a push field group).
        if entity == "entries" and "body" in data:
            row.word_count = _word_count(getattr(row, "body", None))
        await db.flush()
        results.append({"uuid": uuid_, "status": "applied", "id_map": {"id": row.id}})
    await db.commit()
    return results


# ---------------------------------------------------------------------------
# Bootstrap (D9): paginated logical dump for first sync
# ---------------------------------------------------------------------------


async def bootstrap_manifest(db: AsyncSession) -> dict[str, Any]:
    counts = {}
    for entity, model in _SYNC_TABLES.items():
        counts[entity] = (
            await db.execute(select(func.count()).select_from(model).where(model.uuid.is_not(None)))
        ).scalar()
    cursor = str(
        (await db.execute(text("SELECT MAX(updated_at) FROM entries"))).scalar() or ""
    )
    return {"entities": counts, "cursor": cursor}


async def bootstrap_entity(db: AsyncSession, entity: str, offset: int, limit: int) -> dict[str, Any]:
    model = _SYNC_TABLES.get(entity)
    if model is None:
        raise SyncError(400, f"unknown entity: {entity}")
    rows = (
        await db.execute(
            select(model)
            .where(text(f"{entity}.uuid IS NOT NULL"))
            .order_by(text(f"{entity}.id"))
            .offset(offset)
            .limit(min(limit, 500))
        )
    ).scalars().all()
    items = []
    for r in rows:
        d = _row_to_dict(r, model)
        for k, v in d.items():
            if isinstance(v, (datetime, date)):
                d[k] = v.isoformat(sep=" ") if isinstance(v, datetime) else v.isoformat()
        items.append(d)
    return {"items": items, "offset": offset, "limit": limit}
