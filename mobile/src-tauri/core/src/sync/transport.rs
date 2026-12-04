//! The sync transport — the engine's only I/O seam.
//!
//! The core is Tauri-independent and must stay testable on the host, so the
//! engine talks to the desktop through this trait. The Android shell
//! implements it over its HTTP stack; `tests/sync_roundtrip.rs` implements
//! it over an in-memory fake desktop that follows the real endpoint
//! contract (`routers/sync.py`) — the engine is exercised end to end
//! without a network.

use serde_json::Value;

/// One HTTP exchange with the desktop's sync listener.
pub trait SyncTransport {
    /// POST a JSON body (plain for pairing, enveloped once a session is
    /// open) to a full `http://host:port/...` URL. Returns the status code
    /// and parsed JSON body — a non-2xx still carries the FastAPI error
    /// shape `{"detail": "..."}`.
    fn post_json(
        &self,
        url: &str,
        headers: &[(String, String)],
        body: &Value,
    ) -> Result<(u16, Value), String>;

    /// GET a binary body (media pull) with the session + media-proof
    /// headers. Returns (status, content-type, bytes).
    fn get_binary(
        &self,
        url: &str,
        headers: &[(String, String)],
    ) -> Result<(u16, String, Vec<u8>), String>;
}

/// A `SyncTransport` that never leaves the process — the tests' fake
/// desktop lives behind it.
pub struct MockTransport<F>
where
    F: Fn(&str, &[(String, String)], &Value) -> (u16, Value),
{
    handler: F,
}

impl<F> MockTransport<F>
where
    F: Fn(&str, &[(String, String)], &Value) -> (u16, Value),
{
    pub fn new(handler: F) -> Self {
        Self { handler }
    }
}

impl<F> SyncTransport for MockTransport<F>
where
    F: Fn(&str, &[(String, String)], &Value) -> (u16, Value),
{
    fn post_json(
        &self,
        url: &str,
        headers: &[(String, String)],
        body: &Value,
    ) -> Result<(u16, Value), String> {
        Ok((self.handler)(url, headers, body))
    }

    fn get_binary(
        &self,
        _url: &str,
        _headers: &[(String, String)],
    ) -> Result<(u16, String, Vec<u8>), String> {
        // Media pulls are exercised through the real-shell integration; the
        // fake desktop's post_json path covers the manifest bookkeeping.
        Ok((404, "application/octet-stream".into(), Vec::new()))
    }
}
