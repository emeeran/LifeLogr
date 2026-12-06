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

import asyncio
import base64
import binascii
import io
import logging
import hashlib
import hmac as hmac_mod
import json
import secrets
import time
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, cast

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from sqlalchemy import bindparam, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.entry import Entry
from app.models.entry_event import EntryEvent
from app.models.event import Event
from app.models.media import Media
from app.models.note import Note, NoteFolder, NotePage, NoteTag
from app.models.note_media import NoteMedia
from app.models.recording import VoiceRecording
from app.models.reflection_prompt import EntryPrompt
from app.models.sentiment import EntrySentiment
from app.models.sync import SyncDevice, SyncTombstone
from app.models.tag import EntryTag, Tag
from app.models.task import Task
from app.models.template import Template
from app.services.entry_service import _word_count
from app.services.hashtag import extract_hashtags as _extract_hashtags_raw

logger = logging.getLogger(__name__)

PBKDF2_ITERATIONS = 600_000
SESSION_TTL_MINUTES = 60
PAIRING_ATTEMPTS = 5
PAIRING_WINDOW_MINUTES = 60


async def _sync_note_tags(db: AsyncSession, note_id: int, tag_ids: list[int]) -> None:
    """Replace a note's tag associations (the notes save path's rule)."""
    await db.execute(
        text("DELETE FROM note_tags WHERE note_id = :nid AND tag_id NOT IN :tids")
        .bindparams(bindparam("tids", expanding=True)),
        {"nid": note_id, "tids": tag_ids or [-1]},
    )
    for tid in tag_ids:
        await db.execute(
            text(
                "INSERT OR IGNORE INTO note_tags (note_id, tag_id, uuid) "
                "VALUES (:nid, :tid, lower(hex(randomblob(16))))"
            ),
            {"nid": note_id, "tid": tid},
        )


def extract_hashtag_names(body: str) -> list[str]:
    """Unique `#token` names, first-seen order (hashtag.py's contract)."""
    out: list[str] = []
    for name in _extract_hashtags_raw(body):
        if name not in out:
            out.append(name)
    return out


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


def _sweep_expired() -> None:
    """Drop expired sessions/pairing windows (bounded memory on long uptimes)."""
    global _active_pairing_id

    now = time.monotonic()
    for session_id, sess in list(_sessions.items()):
        if now > sess["expires"]:
            _sessions.pop(session_id, None)
    for pairing_id, entry in list(_pairing_state.items()):
        if now - entry["created"] > _PAIRING_WINDOW_SECONDS:
            _pairing_state.pop(pairing_id, None)
    if _active_pairing_id not in _pairing_state:
        _active_pairing_id = None


def _new_pairing_salt() -> str:
    return secrets.token_hex(16)


# ---------------------------------------------------------------------------
# Service functions (router is thin over these)
# ---------------------------------------------------------------------------


async def pair_init(db: AsyncSession, device_name: str, *, loopback: bool) -> dict[str, Any]:
    """Desktop displays the code + QR; this opens the pairing window.

    The window is BOUND to the desktop-generated code: the state stores the
    expected code-derived secret, and ``pair_confirm`` rejects any other
    code. Without that binding, a LAN caller could start its own window and
    self-pair with a code of its choosing (Sourcery review, PR #28) — the
    displayed code was decorative. The code itself only ever returns to a
    loopback caller (the desktop's own settings UI); LAN callers get the
    pairing id + salt and must obtain the code from the desktop screen.

    A LAN caller whose phone is pairing MANUALLY receives the ACTIVE
    loopback-opened window (the one whose code the desktop is displaying)
    instead of a fresh one — a phone-opened window could never confirm,
    because its code is never shown anywhere. Without this, manual pairing
    is dead: the phone would confirm the displayed code against its own
    (different, invisible) window and always 401. The binding stays intact:
    the returned window's expected secret still derives from the code on
    the desktop's screen.
    """
    global _active_pairing_id

    _sweep_expired()

    if not loopback:
        for pid, entry in _pairing_state.items():
            if entry.get("loopback") and time.monotonic() - entry["created"] <= 300:
                # The confirming phone's name replaces the placeholder the
                # desktop UI opened the window with — the proof AND the
                # stored device record must carry the phone's own name.
                entry["device_name"] = device_name[:100]
                return {
                    "pairing_id": pid,
                    "salt": entry["salt"],
                    "device_name": entry["device_name"],
                }
    pairing_id = secrets.token_hex(8)
    salt = _new_pairing_salt()
    code = f"{secrets.randbelow(1_000_000):06d}"
    _pairing_state[pairing_id] = {
        "device_name": device_name[:100],
        "salt": salt,
        "created": time.monotonic(),
        "loopback": loopback,
        # The verifier the confirm step must match — derived from the code
        # THIS desktop generated, never from the phone's claim.
        "expected": derive_pairing_secret(code, salt),
    }
    _active_pairing_id = pairing_id
    result: dict[str, Any] = {"pairing_id": pairing_id, "salt": salt}
    if loopback:
        result["code"] = code
    return result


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
    if not hmac_mod.compare_digest(secret, entry["expected"]):
        # Wrong code: only FAILED attempts consume the rate limit (successful
        # pairings must never poison the window for a legitimate device).
        if _rate_limited("pair"):
            raise SyncError(429, "too many pairing attempts — try again later")
        raise SyncError(401, "pairing code rejected")
    expected = proof_of(secret, f"{pairing_id}:{entry['device_name']}")
    if not hmac_mod.compare_digest(proof, expected):
        # Correct code, bad proof — still a failed attempt.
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
    _sweep_expired()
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


async def validate_session(
    db: AsyncSession, session_id: str
) -> tuple[dict[str, Any], SyncDevice]:
    """Cheap pre-body session check (401 before any request body is read).

    ``open_session_envelope`` still enforces the counter/replay guard once
    the body is parsed; this split exists so heavy routes (media push) can
    reject unauthenticated callers before buffering anything.
    """
    sess = _sessions.get(session_id)
    if sess is None or time.monotonic() > sess["expires"]:
        _sessions.pop(session_id, None)
        raise SyncError(401, "session expired — reopen")
    device = (await db.execute(select(SyncDevice).where(SyncDevice.id == sess["device_id"]))).scalar_one()
    if device.revoked_at is not None:
        _sessions.pop(session_id, None)
        raise SyncError(401, "device revoked")
    return sess, device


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
        _sessions.pop(session_id, None)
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

# The synced entity set. Phase A of the Android plan (docs/plans/
# android-build-plan.md §5 Phase A) extends it from the original journal+
# notes core to the Calendar & Tasks entities and the desktop-computed
# enrichment rows the phone displays read-only (summary/sentiment/prompt
# pills, Diarium-imported per-entry events). Push (§push) still covers only
# entries/notes: phone-side write paths for events/tasks land with the
# mobile Phase F engine, and the field-group conflict contract for them is
# designed there — pull + bootstrap + tombstones cover them fully now.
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
    "events": Event,
    "tasks": Task,
    "entry_events": EntryEvent,
    "entry_prompts": EntryPrompt,
    "entry_sentiments": EntrySentiment,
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


async def changes(db: AsyncSession, cursor: str, entity: str,
                   tombstone_cursor: str = "") -> dict[str, Any]:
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
    # Tombstones page on their own high-water mark when the phone sends one
    # (Phase E engine); otherwise the legacy entity-cursor filter applies.
    # max() of the two: a tombstone newer than the entity cursor but OLDER
    # than the phone's processed mark must not re-deliver forever. The
    # comparison runs on the SECOND-resolution serialized form (the response
    # serializes deleted_at with isoformat, which drops zero microseconds —
    # a raw column compare would strand the boundary row forever).
    tomb_cur = max(cursor, tombstone_cursor)
    tomb = (
        await db.execute(
            select(SyncTombstone)
            .where(
                text(
                    "strftime('%Y-%m-%d %H:%M:%S', sync_tombstones.deleted_at) > :cur"
                )
            )
            .order_by(SyncTombstone.deleted_at)
            .limit(_TOMBSTONE_CAP)
            .params({"cur": tomb_cur})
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
            "tombstone_cursor": str(tomb_new)}


async def media_manifest(
    db: AsyncSession, *, after_id: int | None = None, limit: int = 500
) -> dict[str, Any]:
    """One page of attachment identities for the phone's media reconcile.

    Keyset-paged by ``id`` like ``bootstrap_entity``: a first sync of a large
    library must not build (or hold) one list of every file.
    """
    stmt = select(
        Media.id, Media.uuid, Media.storage_path, Media.file_size, Media.media_type
    ).where(Media.uuid.is_not(None))
    if after_id is not None:
        stmt = stmt.where(Media.id > after_id)
    rows = (await db.execute(stmt.order_by(Media.id).limit(limit))).all()
    return {
        "items": [
            {
                "id": r.id,
                "uuid": r.uuid,
                "storage_path": r.storage_path,
                "size": r.file_size,
                "media_type": r.media_type,
            }
            for r in rows
        ],
        # Present only when the page is full, so the phone knows to ask again.
        "next_after_id": rows[-1].id if len(rows) == limit else None,
    }


# ---------------------------------------------------------------------------
# Media push (phone → desktop): chunked, resumable, sha256-verified
# ---------------------------------------------------------------------------

# Protocol chunks are 1 MiB; this is only a hard bound on one request body
# (an enveloped JSON blob carrying base64), not a chunking requirement.
_PUSH_CHUNK_CAP_BYTES = 4 * 1024 * 1024
# Hard bound on the whole /media/push request body (envelope JSON): base64
# inflates ~4/3, so this covers one maximum chunk with metadata headroom.
_PUSH_BODY_CAP_BYTES = 8 * 1024 * 1024


def _is_hex(value: str, length: int) -> bool:
    return len(value) == length and all(c in "0123456789abcdef" for c in value)


def _push_staging_paths(media_uuid: str) -> tuple[Path, Path]:
    """Staging paths for an in-flight push, under ``DATA_DIR/tmp``.

    Top-level files with the ``sync-push-`` prefix — the daily tmp sweep
    (SchedulerService, 24 h min age) removes parts orphaned by a phone that
    never finished, so a half-pushed photo can never wedge the desktop.
    """
    tmp = Path(settings.DATA_DIR) / "tmp"
    return (
        tmp / f"sync-push-{media_uuid}.part",
        tmp / f"sync-push-{media_uuid}.meta.json",
    )


def _stage_private(path: Path) -> None:
    """Create the staging file readable only by this user (0600).

    Chunks of a (future) encrypted entry's attachment arrive as ciphertext
    over the wire but are staged as cleartext parts until finalize; the
    restrictive mode keeps other local users out of the window. Full
    at-rest staging parity with the LLM1 codec lands with the Phase E media
    sync engine (docs/plans/2026-12-04-android-plan.md §5 E4).
    """
    path.touch()
    path.chmod(0o600)


def _load_push_meta(part_path: Path, meta_path: Path) -> dict[str, Any]:
    try:
        meta = json.loads(meta_path.read_text())
    except (OSError, ValueError) as exc:
        raise SyncError(409, "push meta missing or unreadable — restart the push") from exc
    if not part_path.exists():
        raise SyncError(409, "push part vanished — restart the push")
    return cast(dict[str, Any], meta)


async def media_push(db: AsyncSession, payload: dict[str, Any]) -> dict[str, Any]:
    """Apply one chunk of a phone → desktop media upload (protocol §push).

    Hardening (PR #28 review): the announced size is capped at the media
    limit BEFORE any staging, the chunk sha is verified before the encoded
    length is decoded (so nothing oversized is materialised), malformed
    base64 is a 422 rather than a 500, validation failures clear staging
    while operational failures keep it (the phone may retry the finalize),
    and the phone uuid is assigned in the upload's own transaction so a
    crash can never strand an unrecognised row. When ``ocr_lang`` is set
    and the file is an image, OCR runs on arrival and the text rides the
    finalize response — and is recomputed on a retry's ``duplicate``
    response, so a lost response never loses the text.
    """
    media_uuid = str(payload.get("uuid", "")).lower()
    if not _is_hex(media_uuid, 32):
        raise SyncError(400, "uuid must be 32 hex chars")
    offset = payload.get("offset")
    if not isinstance(offset, int) or offset < 0:
        raise SyncError(400, "offset must be a non-negative integer")
    chunk_b64 = str(payload.get("chunk_b64", ""))
    # Reject the ENCODED length before decoding: an oversized chunk never
    # reaches memory as bytes.
    if len(chunk_b64) > (_PUSH_CHUNK_CAP_BYTES * 4 // 3 + 4):
        raise SyncError(413, "chunk exceeds the push cap")
    try:
        chunk = base64.b64decode(chunk_b64, validate=False)
    except (ValueError, binascii.Error) as exc:
        raise SyncError(422, "chunk_b64 is not valid base64") from exc
    chunk_sha = str(payload.get("chunk_sha256", ""))
    if hashlib.sha256(chunk).hexdigest() != chunk_sha:
        raise SyncError(409, "chunk sha256 mismatch — resend this chunk")

    # Idempotency gate first: a finished push answers duplicate, whatever
    # the phone sends afterwards (retry storms after a lost response).
    existing = (
        (await db.execute(select(Media).where(Media.uuid == media_uuid))).scalar_one_or_none()
    )
    if existing is not None:
        result: dict[str, Any] = {"status": "duplicate", "id": existing.id}
        # A lost finalize response must not lose the OCR text: recompute it
        # on the retry (deterministic, idempotent, no storage needed). A
        # retry restarts at offset 0, so the language arrives in the
        # first-chunk meta — accept either level.
        raw_meta = payload.get("meta")
        retry_meta: dict[str, Any] = raw_meta if isinstance(raw_meta, dict) else {}
        lang = payload.get("ocr_lang") or retry_meta.get("ocr_lang")
        if existing.media_type == "image" and lang:
            text = await _ocr_pushed_image(await _read_media_bytes(existing), str(lang))
            if text is not None:
                result["ocr_text"] = text
        return result

    part_path, meta_path = _push_staging_paths(media_uuid)
    if offset == 0:
        meta = payload.get("meta")
        if not isinstance(meta, dict):
            raise SyncError(400, "first chunk must carry the file meta")
        entry_uuid = str(meta.get("entry_uuid", "")).lower()
        size = meta.get("size")
        file_sha = str(meta.get("sha256", ""))
        filename = str(meta.get("filename", ""))
        mime = str(meta.get("mime", ""))
        if not _is_hex(entry_uuid, 32):
            raise SyncError(400, "meta.entry_uuid must be 32 hex chars")
        if not isinstance(size, int) or size <= 0:
            raise SyncError(400, "meta.size must be a positive integer")
        # Cap the ANNOUNCED size up front: otherwise a phone can make the
        # desktop stage gigabytes in DATA_DIR/tmp before the upload
        # pipeline's own cap ever runs (review: oversized pushes fill
        # staging storage).
        if size > settings.MAX_MEDIA_SIZE_BYTES:
            raise SyncError(413, f"announced size exceeds the media cap ({settings.MAX_MEDIA_SIZE_BYTES} bytes)")
        if not _is_hex(file_sha, 64):
            raise SyncError(400, "meta.sha256 must be a 64-char hex digest")
        if not filename or not mime:
            raise SyncError(400, "meta.filename and meta.mime are required")
        part_path.parent.mkdir(parents=True, exist_ok=True)
        # A restart at offset 0 overwrites any earlier attempt wholesale.
        part_path.write_bytes(b"")
        _stage_private(part_path)
        meta_path.write_text(
            json.dumps(
                {
                    "entry_uuid": entry_uuid,
                    "filename": filename,
                    "mime": mime,
                    "size": size,
                    "sha256": file_sha,
                    "caption": meta.get("caption"),
                    "ocr_lang": meta.get("ocr_lang"),
                }
            )
        )
        _stage_private(meta_path)
    meta = _load_push_meta(part_path, meta_path)

    current = part_path.stat().st_size
    if offset != current:
        raise SyncError(409, f"offset mismatch: next expected chunk at {current}")
    if current + len(chunk) > int(meta["size"]):
        raise SyncError(409, "chunk overflows the announced size")
    with part_path.open("ab") as fh:
        fh.write(chunk)
    received = part_path.stat().st_size
    if received < int(meta["size"]):
        return {"status": "partial", "received": received}

    # Final chunk: verify the assembled whole, then reuse the desktop upload
    # pipeline. Reads the ≤ 25 MiB part fully into memory — the same bound
    # every desktop upload already pays.
    data = part_path.read_bytes()
    if hashlib.sha256(data).hexdigest() != str(meta["sha256"]):
        _discard_push_staging(part_path, meta_path)
        raise SyncError(409, "whole-file sha256 mismatch — restart the push")
    entry = (
        (await db.execute(select(Entry).where(Entry.uuid == str(meta["entry_uuid"]))))
        .scalar_one_or_none()
    )
    if entry is None:
        _discard_push_staging(part_path, meta_path)
        raise SyncError(409, "entry not found on the desktop — push the entry first")

    from app.core.exceptions import MediaSizeError
    from app.services.media_service import MediaService

    try:
        media = await MediaService(db).upload(
            entry.id,
            str(meta["filename"]),
            str(meta["mime"]),
            data,
            caption=meta.get("caption"),
            sync_uuid=media_uuid,
        )
    except (MediaSizeError, ValueError) as exc:
        # Validation (bad signature, disallowed MIME, oversize): a permanent
        # rejection — clear staging so the phone doesn't retry into the
        # same wall forever.
        _discard_push_staging(part_path, meta_path)
        raise SyncError(422, f"upload rejected: {exc}") from exc
    except Exception as exc:
        # Operational (disk/DB hiccup): keep the staged chunks — the phone
        # can retry the finalize without re-uploading.
        logger.warning("sync: media push finalize failed (staging kept for retry)", exc_info=True)
        raise SyncError(500, f"upload failed, retry the finalize: {exc}") from exc

    _discard_push_staging(part_path, meta_path)
    logger.info("sync: stored pushed media %s on entry %s", media_uuid, entry.id)

    ocr_text: str | None = None
    if media.media_type == "image" and meta.get("ocr_lang"):
        ocr_text = await _ocr_pushed_image(data, str(meta["ocr_lang"]))
    result = {"status": "stored", "id": media.id, "media_type": media.media_type}
    if ocr_text is not None:
        result["ocr_text"] = ocr_text
    return result


def _discard_push_staging(part_path: Path, meta_path: Path) -> None:
    part_path.unlink(missing_ok=True)
    meta_path.unlink(missing_ok=True)


async def _read_media_bytes(media: Media) -> bytes:
    """Read a stored media row's plaintext bytes (decrypting if LLM1)."""
    path = settings.MEDIA_DIR / media.storage_path
    if not path.is_file():
        return b""
    from app.services.media_crypto import decrypt_media

    data = path.read_bytes()
    if data[:4] == b"LLM1":
        try:
            return await asyncio.to_thread(decrypt_media, data, media.storage_path)
        except Exception:
            logger.warning("sync: could not decrypt media %s for re-OCR", media.uuid, exc_info=True)
            return b""
    return data


# Pixel budget before OCR: a crafted huge-dimension image could otherwise
# make Pillow/Tesseract consume unbounded memory/CPU (review: crafted image
# stalls desktop OCR). Tesseract itself is the wall-clock risk; the wait_for
# returns the request even if the worker thread lingers.
_OCR_MAX_PIXELS = 30_000_000
_OCR_TIMEOUT_SECONDS = 60


async def _ocr_pushed_image(data: bytes, lang: str) -> str | None:
    """OCR a phone-pushed image; never fatal (the upload is already stored).

    Mirrors the graceful-degradation rule of the enrichment pipeline: a
    missing tesseract binary or language pack logs a warning and the push
    simply completes without OCR text — the phone embeds nothing, exactly
    like the desktop SPA degrades when the OCR endpoint 500s.
    """
    from app.services.ocr_service import SUPPORTED_OCR_LANGS, ocr_image_bytes

    if lang not in SUPPORTED_OCR_LANGS:
        logger.warning("sync: ignoring push OCR request for unsupported lang %r", lang)
        return None
    try:
        # Dimension guard first: PIL decodes the header cheaply; refuse to
        # hand absurd images to Tesseract.
        def _within_budget(file_data: bytes) -> bool:
            from PIL import Image

            with Image.open(io.BytesIO(file_data)) as img:
                return img.width * img.height <= _OCR_MAX_PIXELS

        if not await asyncio.to_thread(_within_budget, data):
            logger.warning("sync: skipping OCR of pushed media over the pixel budget")
            return None
        return await asyncio.wait_for(
            asyncio.to_thread(ocr_image_bytes, data, lang), timeout=_OCR_TIMEOUT_SECONDS
        )
    except TimeoutError:
        logger.warning("sync: OCR of pushed media timed out after %ss", _OCR_TIMEOUT_SECONDS)
        return None
    except Exception:
        logger.warning("sync: OCR of pushed media failed (tesseract unavailable?)", exc_info=True)
        return None


# ---------------------------------------------------------------------------
# Push: apply phone changes with field-group LWW (§3)
# ---------------------------------------------------------------------------

_FIELD_GROUPS = {
    "entries": {
        "content": ("body", "mood", "summary"),
        "meta": ("title", "entry_date"),
        # H5: encryption state travels as flags — the phone's encrypt/
        # decrypt commands push ciphertext bodies + these flags so both
        # rows converge (the at-rest formats are identical).
        "flags": (
            "is_pinned", "is_deleted", "deleted_at",
            "is_encrypted", "encrypted_at", "encryption_salt",
        ),
    },
    "notes": {
        "content": ("body",),
        "meta": ("title",),
        "flags": (
            "is_pinned", "is_deleted", "deleted_at",
            "is_encrypted", "encrypted_at", "encryption_salt",
        ),
    },
    "events": {
        "content": ("description",),
        "meta": (
            "title", "start_at", "end_at", "all_day", "color",
            "recurrence", "interval", "weekdays", "until", "notify_at",
        ),
        "flags": ("is_deleted", "deleted_at"),
    },
    "tasks": {
        "content": ("notes",),
        "meta": (
            "title", "status", "priority", "start_date", "due_date", "progress",
            "parent_uuid", "position", "linked_entity_type", "linked_entity_uuid",
        ),
        "flags": ("is_deleted", "deleted_at"),
    },
}

# Column types the phone's push data needs coerced from JSON strings.
# (Model-truth: tasks.start/due_date are DateTime, events.until is Date.)
_DATE_COLUMNS = {"entries": {"entry_date"}, "events": {"until"}}
_DATETIME_COLUMNS = {
    "events": {"start_at", "end_at", "notify_at", "notified_at", "deleted_at"},
    "tasks": {"start_date", "due_date", "completed_at", "deleted_at"},
}

# Enum validation for pushed values (the schemas' Literals) — a bad value
# must reject the op, not poison the row for every later API read.
_PUSH_ENUMS: dict[tuple[str, str], set[str]] = {
    ("tasks", "status"): {"todo", "in_progress", "done"},
    ("tasks", "priority"): {"low", "normal", "high", "highest"},
    ("tasks", "linked_entity_type"): {"entry", "note"},
    ("events", "recurrence"): {"daily", "weekly", "monthly", "yearly"},
}


async def push(db: AsyncSession, changes_in: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Apply phone-side changes; per-field-group LWW with merge markers.

    v1 push covers entries + notes (the user-authored entities with soft
    delete); attachments/tags propagate phone→desktop via dedicated creates
    in a follow-up — the pull side already covers them fully.
    """
    # Snapshot each row's PRE-BATCH updated_at: a phone edit touching two
    # field groups arrives as two ops with the same base, and the first
    # apply bumps updated_at — comparing against the live value would mark
    # the second op a conflict against the phone's own earlier op.
    pre_batch_updated: dict[tuple[str, str], Any] = {}
    loaded_rows: dict[tuple[str, str], Any] = {}
    wanted: dict[str, set[str]] = defaultdict(set)
    for change in changes_in:
        entity = str(change.get("entity") or "")
        uuid_ = str(change.get("uuid") or "")
        if entity in _FIELD_GROUPS and uuid_:
            wanted[entity].add(uuid_)
    # One lookup per entity per chunk instead of one per change: a 500-change
    # batch used to cost ~500 SELECTs before any work was applied.
    for entity, uuids in wanted.items():
        model = _SYNC_TABLES[entity]
        unique = list(uuids)
        for start in range(0, len(unique), 400):
            chunk = unique[start : start + 400]
            rows = (
                (await db.execute(select(model).where(model.uuid.in_(chunk)))).scalars().all()
            )
            for row in rows:
                key = (entity, row.uuid)
                pre_batch_updated[key] = row.updated_at
                loaded_rows[key] = row

    results: list[dict[str, Any]] = []
    for change in changes_in:
        entity = str(change.get("entity") or "")
        uuid_ = str(change.get("uuid") or "")
        field_group = change.get("field_group")
        data = change.get("data", {})
        base = change.get("base_updated_at")
        if entity not in _FIELD_GROUPS or not uuid_:
            results.append({"uuid": uuid_, "status": "rejected", "detail": "unsupported entity"})
            continue
        model = _SYNC_TABLES[entity]
        row = loaded_rows.get((entity, uuid_))
        if row is None:
            if change.get("op") == "create":
                allowed = {c for group in _FIELD_GROUPS[entity].values() for c in group}
                coerced = {}
                for k, v in data.items():
                    if k not in allowed:
                        continue
                    if k in _DATE_COLUMNS.get(entity, set()) and isinstance(v, str):
                        v = datetime.strptime(v, "%Y-%m-%d").date()
                    if k in _DATETIME_COLUMNS.get(entity, set()) and isinstance(v, str):
                        v = datetime.fromisoformat(v)
                    coerced[k] = v
                # The uuid-FK identity keys are not model columns — resolve
                # them AFTER construction instead of passing them through
                # Task(**coerced) (a TypeError).
                parent_uuid = coerced.pop("parent_uuid", None)
                linked_uuid = coerced.pop("linked_entity_uuid", None)
                bad_enum = any(
                    v is not None and (entity, k) in _PUSH_ENUMS and v not in _PUSH_ENUMS[(entity, k)]
                    for k, v in coerced.items()
                )
                if bad_enum:
                    results.append(
                        {"uuid": uuid_, "status": "rejected", "detail": "invalid enum value"}
                    )
                    continue
                row = model(**coerced)
                row.uuid = uuid_
                if entity == "tasks":
                    # TaskService.create parity: a created-done task gets its
                    # completed_at immediately.
                    if row.status == "done":
                        row.completed_at = datetime.now(UTC)
                    if parent_uuid is not None:
                        parent = (
                            await db.execute(
                                select(Task).where(Task.uuid == str(parent_uuid))
                            )
                        ).scalar_one_or_none()
                        if parent is not None and not parent.is_deleted:
                            row.parent_id = parent.id
                    if linked_uuid is not None and row.linked_entity_type == "entry":
                        entry_link = (
                            await db.execute(
                                select(Entry).where(Entry.uuid == str(linked_uuid))
                            )
                        ).scalar_one_or_none()
                        if entry_link is not None:
                            row.linked_entity_id = entry_link.id
                    elif linked_uuid is not None and row.linked_entity_type == "note":
                        note_link = (
                            await db.execute(
                                select(Note).where(Note.uuid == str(linked_uuid))
                            )
                        ).scalar_one_or_none()
                        if note_link is not None:
                            row.linked_entity_id = note_link.id
                # Phone-created entries go through no EntryService path —
                # keep the denormalized word count in step with the body so
                # the stats SUM (and calendar) stay exact for them too.
                if entity == "entries":
                    body = coerced.get("body")
                    row.word_count = _word_count(body if isinstance(body, str) else None)
                db.add(row)
                await db.flush()
                loaded_rows[(entity, uuid_)] = row
                pre_batch_updated[(entity, uuid_)] = row.updated_at
                results.append({"uuid": uuid_, "status": "applied", "id_map": {"id": row.id}})
            else:
                results.append({"uuid": uuid_, "status": "missing"})
            continue

        desktop_updated = pre_batch_updated.get((entity, uuid_))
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
        group_fields = _FIELD_GROUPS[entity].get(field_group or "")
        update_allowed: set[str] = set(group_fields) if group_fields else set()

        # Validation + FK resolution BEFORE any assignment: a rejected op
        # must leave the row untouched AND report exactly one result.
        reject: str | None = None

        # Enum validation (the schemas' Literals). Unhashable/malformed
        # values reject instead of raising.
        for (ent, field), values in _PUSH_ENUMS.items():
            if ent == entity and field in data and data[field] is not None:
                v = data[field]
                if not isinstance(v, str) or v not in values:
                    reject = f"invalid {field}: {v!r}"
                    break

        # Tasks: resolve uuid-keyed FK identity (protocol §2) up front.
        has_new_parent = False
        new_parent: int | None = None
        has_new_linked = False
        new_linked: int | None = None
        if reject is None and entity == "tasks":
            if "parent_uuid" in data:
                has_new_parent = True
                parent_uuid = data["parent_uuid"]
                if parent_uuid is None:
                    new_parent = None
                else:
                    parent = (
                        await db.execute(
                            select(Task).where(Task.uuid == str(parent_uuid))
                        )
                    ).scalar_one_or_none()
                    if parent is None or parent.is_deleted:
                        # Phone-apply parity: an unresolvable parent promotes
                        # to root — the relationship heals when the parent's
                        # next change re-pulls (rejecting would DROP the op
                        # and lose the task/edit entirely).
                        new_parent = None
                    else:
                        # Acyclic guard (the TaskService rule): the parent
                        # chain cannot include this row. Bounded walk — a
                        # pre-existing corrupt cycle cannot loop forever.
                        walk: Task | None = parent
                        seen: set[int] = set()
                        while walk is not None and walk.id not in seen:
                            if walk.id == row.id:
                                reject = "parent task would create a cycle"
                                break
                            seen.add(walk.id)
                            pid = walk.parent_id
                            walk = (
                                None
                                if pid is None
                                else (
                                    await db.execute(
                                        select(Task).where(Task.id == pid)
                                    )
                                ).scalar_one_or_none()
                            )
                        if reject is None:
                            new_parent = parent.id
            # The linked pair moves together: a type change without a uuid
            # clears the id (never a new type over a stale id), and an
            # unresolvable uuid clears the pair.
            linked_type = data.get("linked_entity_type", row.linked_entity_type)
            has_new_linked = "linked_entity_uuid" in data or (
                "linked_entity_type" in data
                and data["linked_entity_type"] != row.linked_entity_type
            )
            if has_new_linked:
                link_uuid = data.get("linked_entity_uuid")
                if link_uuid is None or linked_type not in ("entry", "note"):
                    new_linked = None
                elif linked_type == "entry":
                    entry_link = (
                        await db.execute(
                            select(Entry).where(Entry.uuid == str(link_uuid))
                        )
                    ).scalar_one_or_none()
                    new_linked = entry_link.id if entry_link else None
                else:
                    note_link = (
                        await db.execute(
                            select(Note).where(Note.uuid == str(link_uuid))
                        )
                    ).scalar_one_or_none()
                    new_linked = note_link.id if note_link else None

        if reject is not None:
            results.append({"uuid": uuid_, "status": "rejected", "detail": reject})
            continue

        for k, v in data.items():
            if k in update_allowed:
                # JSON carries dates as ISO strings — coerce for the
                # column types (Date vs DateTime).
                if k in _DATE_COLUMNS.get(entity, set()) and isinstance(v, str):
                    v = datetime.strptime(v, "%Y-%m-%d").date()
                if k in _DATETIME_COLUMNS.get(entity, set()) and isinstance(v, str):
                    v = datetime.fromisoformat(v)
                setattr(row, k, v)
        if entity == "tasks":
            if has_new_parent:
                row.parent_id = new_parent
            if has_new_linked:
                row.linked_entity_id = new_linked
                if new_linked is None:
                    row.linked_entity_type = None
            # completed_at is service-managed on status transitions (the
            # TaskService contract) — only for ops whose group carries
            # status (a stray status in a content-group op must not flip it).
            if "status" in update_allowed and data.get("status") == "done":
                if row.completed_at is None:
                    row.completed_at = datetime.now(UTC)
            elif "status" in update_allowed and data.get("status") != "done":
                row.completed_at = None
        # Same word-count invariant as EntryService.update: re-derive whenever
        # the body changed (push only carries plaintext entries — encryption
        # is desktop-side and not a push field group).
        if entity == "entries" and "body" in data:
            # Ciphertext bodies count 0 (the desktop's own rule) — an
            # encrypted entry pushed from the phone carries ciphertext.
            if getattr(row, "is_encrypted", False):
                row.word_count = 0
            else:
                row.word_count = _word_count(getattr(row, "body", None))
        if entity == "notes":
            if "body" in data and not getattr(row, "is_encrypted", False):
                # Tags-in-text: the desktop's save path re-derives hashtag
                # associations — a pushed body without the re-derivation
                # would leave the desktop's note_tags stale. Ciphertext
                # bodies carry no hashtags (the phone's decrypt re-derives
                # and re-pushes anyway).
                from app.services.hashtag import resolve_tag_ids

                names = extract_hashtag_names(getattr(row, "body", "") or "")
                tag_ids = await resolve_tag_ids(db, names)
                await _sync_note_tags(db, row.id, tag_ids)
            if data.get("is_deleted") is True:
                # The desktop's delete re-parents children into the deleted
                # note's slot — mirror it so a pushed trash flag cannot leave
                # children dangling under a hidden parent.
                await db.execute(
                    text(
                        "UPDATE notes SET parent_note_id = "
                        "(SELECT parent_note_id FROM notes WHERE id = :id) "
                        "WHERE parent_note_id = :id"
                    ),
                    {"id": row.id},
                )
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


async def bootstrap_entity(
    db: AsyncSession, entity: str, offset: int, limit: int, after_id: Any = None
) -> dict[str, Any]:
    """First-sync snapshot, paginated.

    ``after_id`` is the delete-proof pagination mode: pages are keyed on
    ``id > after_id``, so rows purged between pages can never shift the
    window and strand a survivor (the offset mode is kept for the documented
    v1 contract; the Phase E phone engine uses ``after_id``). The response
    carries ``next_after_id`` — the last row's id — for the next call.
    """
    model = _SYNC_TABLES.get(entity)
    if model is None:
        raise SyncError(400, f"unknown entity: {entity}")
    # Junction tables have no id column — their composite key drives the
    # delete-proof pagination instead (same contract as the keyset pull).
    keys = _KEYSET_KEYS.get(entity, ("id",))
    stmt = select(model).where(text(f"{entity}.uuid IS NOT NULL"))
    if after_id is not None:
        if len(keys) == 1:
            stmt = stmt.where(text(f"{entity}.{keys[0]} > :after_id")).params(
                after_id=after_id
            )
        else:
            pair = str(after_id).split(",")
            if len(pair) == 2 and all(p.isdigit() for p in pair):
                stmt = stmt.where(
                    text(
                        f"({entity}.{keys[0]} > :k0) OR "
                        f"({entity}.{keys[0]} = :k0 AND {entity}.{keys[1]} > :k1)"
                    )
                ).params(k0=int(pair[0]), k1=int(pair[1]))
        offset = 0
    stmt = stmt.order_by(*(text(f"{entity}.{k}") for k in keys)).offset(offset).limit(min(limit, 500))
    rows = (await db.execute(stmt)).scalars().all()
    items = []
    next_after_id = None
    for r in rows:
        d = _row_to_dict(r, model)
        for k, v in d.items():
            if isinstance(v, (datetime, date)):
                d[k] = v.isoformat(sep=" ") if isinstance(v, datetime) else v.isoformat()
        items.append(d)
        if len(keys) == 1:
            next_after_id = d.get("id", next_after_id)
        else:
            next_after_id = f"{d.get(keys[0])},{d.get(keys[1])}"
    return {"items": items, "offset": offset, "limit": limit, "next_after_id": next_after_id}
