//! Wire errors — the shape `frontend/src/api/mobile/errors.ts` expects.
//!
//! Tauri v2 rejects the `invoke()` promise with the serialized error value,
//! and `toApiError` reads `{ status, detail }` off it, so every command
//! returns `Result<Value, WireError>` and the existing toast/storeError
//! paths keep working unchanged on mobile.

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct WireError {
    pub status: i64,
    pub detail: String,
}

impl WireError {
    /// 404 — resource missing (deleted entries count as missing, matching
    /// the desktop's `get_entry_or_raise`).
    pub fn not_found(detail: impl Into<String>) -> Self {
        Self {
            status: 404,
            detail: detail.into(),
        }
    }

    /// 422 — request validation (body length, date shape, unknown ids).
    pub fn validation(detail: impl Into<String>) -> Self {
        Self {
            status: 422,
            detail: detail.into(),
        }
    }

    /// 409 — state conflict (merge of encrypted entries, etc.).
    pub fn conflict(detail: impl Into<String>) -> Self {
        Self {
            status: 409,
            detail: detail.into(),
        }
    }

    /// 500 — storage failure. Kept terse on purpose: the renderer logs the
    /// command name alongside it.
    pub fn internal(detail: impl Into<String>) -> Self {
        Self {
            status: 500,
            detail: detail.into(),
        }
    }
}

impl From<rusqlite::Error> for WireError {
    fn from(e: rusqlite::Error) -> Self {
        WireError::internal(format!("store error: {e}"))
    }
}

impl std::fmt::Display for WireError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}", self.status, self.detail)
    }
}

impl std::error::Error for WireError {}

/// Every command's result: the FastAPI response JSON, or a wire error.
pub type CmdResult = Result<serde_json::Value, WireError>;
