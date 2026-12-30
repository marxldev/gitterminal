use serde::Serialize;

/// Every command returns `AppResult<T>`. Errors cross the IPC boundary as
/// `{ kind, message }` so the UI can react to specific failure kinds
/// (for example prompting for Bitbucket credentials on `auth`).
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Git(String),
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Bitbucket(String),
    #[error("{0}")]
    Auth(String),
    #[error("{0}")]
    Other(String),
    /// The user cancelled (for example a sign-in waiting for the browser).
    #[error("Cancelled")]
    Cancelled,
}

impl AppError {
    fn kind(&self) -> &'static str {
        match self {
            AppError::Git(_) => "git",
            AppError::Io(_) => "io",
            AppError::Bitbucket(_) => "bitbucket",
            AppError::Auth(_) => "auth",
            AppError::Other(_) => "other",
            AppError::Cancelled => "cancelled",
        }
    }
}

#[derive(Serialize)]
struct ErrorPayload<'a> {
    kind: &'a str,
    message: String,
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        ErrorPayload {
            kind: self.kind(),
            message: self.to_string(),
        }
        .serialize(s)
    }
}

impl From<reqwest::Error> for AppError {
    fn from(e: reqwest::Error) -> Self {
        AppError::Bitbucket(format!("Network error: {e}"))
    }
}

impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        AppError::Other(format!("JSON error: {e}"))
    }
}

impl From<keyring::Error> for AppError {
    fn from(e: keyring::Error) -> Self {
        AppError::Auth(format!("Keychain error: {e}"))
    }
}

impl From<tauri::Error> for AppError {
    fn from(e: tauri::Error) -> Self {
        AppError::Other(e.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
