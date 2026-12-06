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
    /// headers. Returns (status, content-type, response headers, bytes) —
    /// the headers carry the desktop's `X-Sync-Media-Sha256` digest the
    /// phone verifies.
    fn get_binary(&self, url: &str, headers: &[(String, String)]) -> Result<BinaryReply, String>;
}

/// A raw binary transport reply: (status, content-type, headers, bytes).
/// `MockTransport`'s default binary handler has this shape; naming it keeps
/// the struct's default parameter readable (and clippy's type-complexity
/// check quiet).
pub type BinaryReply = (u16, String, Vec<(String, String)>, Vec<u8>);

/// A `SyncTransport` that never leaves the process — the tests' fake
/// desktop lives behind it.
pub struct MockTransport<F, B = fn(&str, &[(String, String)]) -> BinaryReply>
where
    F: Fn(&str, &[(String, String)], &Value) -> (u16, Value),
{
    handler: F,
    binary: B,
}

impl<F> MockTransport<F>
where
    F: Fn(&str, &[(String, String)], &Value) -> (u16, Value),
{
    pub fn new(handler: F) -> Self {
        Self {
            handler,
            binary: |_, _| {
                (
                    404,
                    "application/octet-stream".into(),
                    Vec::new(),
                    Vec::new(),
                )
            },
        }
    }

    /// Attach a binary handler so tests can exercise the media-pull path.
    pub fn with_binary<B>(self, binary: B) -> MockTransport<F, B>
    where
        B: Fn(&str, &[(String, String)]) -> BinaryReply,
    {
        MockTransport {
            handler: self.handler,
            binary,
        }
    }
}

impl<F, B> SyncTransport for MockTransport<F, B>
where
    F: Fn(&str, &[(String, String)], &Value) -> (u16, Value),
    B: Fn(&str, &[(String, String)]) -> BinaryReply,
{
    fn post_json(
        &self,
        url: &str,
        headers: &[(String, String)],
        body: &Value,
    ) -> Result<(u16, Value), String> {
        Ok((self.handler)(url, headers, body))
    }

    fn get_binary(&self, url: &str, headers: &[(String, String)]) -> Result<BinaryReply, String> {
        Ok((self.binary)(url, headers))
    }
}
