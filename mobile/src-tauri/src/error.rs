//! Command error type mirroring the desktop API's `ApiError` contract:
//! every error crosses the IPC boundary as `{ status, detail }` so the TS
//! side can reconstruct an `ApiError` and all existing toast paths keep
//! working unchanged.

use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum CommandError {
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    Conflict(String),
    #[error("store error: {0}")]
    Store(String),
}

impl CommandError {
    pub fn not_found(what: &str) -> Self {
        Self::NotFound(format!("{what} not found"))
    }
    pub fn invalid(msg: impl Into<String>) -> Self {
        Self::Invalid(msg.into())
    }
}

impl From<rusqlite::Error> for CommandError {
    fn from(e: rusqlite::Error) -> Self {
        match &e {
            rusqlite::Error::QueryReturnedNoRows => Self::NotFound("row not found".into()),
            // Unique/PK violations surface as 409 so the UI can say "already exists".
            rusqlite::Error::SqliteFailure(err, _)
                if err.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                Self::Conflict("conflicting value (already exists?)".into())
            }
            _ => {
                log::error!("store error: {e}");
                Self::Store(e.to_string())
            }
        }
    }
}

#[derive(Serialize)]
struct WireError {
    status: u16,
    detail: String,
}

impl Serialize for CommandError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let status = match self {
            Self::NotFound(_) => 404,
            Self::Invalid(_) => 422,
            Self::Conflict(_) => 409,
            Self::Store(_) => 500,
        };
        WireError {
            status,
            detail: self.to_string(),
        }
        .serialize(s)
    }
}
