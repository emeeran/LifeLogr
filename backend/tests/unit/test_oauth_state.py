"""OAuthStateStore — CSRF state-token issue/consume lifecycle.

These lock the single-use + TTL contract that every OAuth loopback callback
(Google Drive / Dropbox / OneDrive / Box) relies on. A regression here is an
account-takeover vector (a forged/stale redirect would be accepted), so the
cases below are the security boundary.
"""

from __future__ import annotations

import time

from app.core.oauth_state import OAuthStateStore


def test_issue_returns_nonempty_token() -> None:
    state = OAuthStateStore().issue()
    assert isinstance(state, str)
    assert len(state) >= 16  # token_urlsafe(24) → ~32 chars


def test_take_valid_then_single_use() -> None:
    store = OAuthStateStore()
    state, _, _ = store.issue_with_pkce()
    assert store.take(state) is not None
    # Single-use: a second take of the same token must fail.
    assert store.take(state) is None


def test_take_rejects_empty_and_unknown() -> None:
    store = OAuthStateStore()
    store.issue()
    assert store.take(None) is None
    assert store.take("") is None
    assert store.take("not-a-real-state") is None


def test_expired_state_is_rejected() -> None:
    store = OAuthStateStore(ttl_seconds=60)
    state, _, _ = store.issue_with_pkce()
    # Force the issued timestamp beyond the TTL without waiting.
    store._pending[state] = time.time() - 120
    assert store.take(state) is None


def test_issue_sweeps_expired_entries() -> None:
    store = OAuthStateStore(ttl_seconds=60)
    old = store.issue()
    store._pending[old] = time.time() - 120
    new = store.issue()
    assert new != old
    assert old not in store._pending


def test_stores_are_isolated_per_provider() -> None:
    store_a = OAuthStateStore()
    store_b = OAuthStateStore()
    state, _, _ = store_a.issue_with_pkce()
    # A state issued by provider A must not be takeable by provider B's store.
    assert store_b.take(state) is None
    assert store_a.take(state) is not None
