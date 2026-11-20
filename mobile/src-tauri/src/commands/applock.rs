//! App lock (D5): a UI gate — PBKDF2-hashed passcode in the app-local
//! settings table (600k iterations, matching the desktop's PBKDF2 params).
//! This gates the UI, not the DB; per-item encryption still protects
//! encrypted entries. Biometric unlock rides tauri-plugin-biometric at P5.
//! The full lock-screen component lands with SettingsMobile (P5).

use hmac::Hmac;
use pbkdf2::pbkdf2;
use rand::RngCore;
use sha2::Sha256;
use tauri::State;

use crate::error::CommandError;
use crate::state::AppState;

const ITERATIONS: u32 = 600_000;
const SALT_LEN: usize = 16;
const KEY_LEN: usize = 32;

fn setting_get(state: &AppState, key: &str) -> Option<String> {
    let conn = state.db.lock().unwrap();
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        [key],
        |r| r.get::<_, String>(0),
    )
    .ok()
}

fn setting_set(state: &AppState, key: &str, value: &str) {
    let conn = state.db.lock().unwrap();
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = ?2",
        [key, value],
    )
    .ok();
}

fn derive(passcode: &str, salt: &[u8]) -> [u8; KEY_LEN] {
    let mut out = [0u8; KEY_LEN];
    pbkdf2::<Hmac<Sha256>>(passcode.as_bytes(), salt, ITERATIONS, &mut out);
    out
}

fn encode_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[tauri::command]
pub fn applock_is_set(state: State<AppState>) -> Result<bool, CommandError> {
    Ok(setting_get(&state, "applock_hash").is_some())
}

#[tauri::command]
pub fn applock_set(state: State<AppState>, passcode: String) -> Result<(), CommandError> {
    if passcode.len() < 4 {
        return Err(CommandError::invalid("passcode must be at least 4 characters"));
    }
    let mut salt = [0u8; SALT_LEN];
    rand::rng().fill_bytes(&mut salt);
    let hash = derive(&passcode, &salt);
    setting_set(&state, "applock_salt", &encode_hex(&salt));
    setting_set(&state, "applock_hash", &encode_hex(&hash));
    Ok(())
}

#[tauri::command]
pub fn applock_verify(state: State<AppState>, passcode: String) -> Result<bool, CommandError> {
    let conn = state.db.lock().unwrap();
    Ok(verify_inner(&conn, &passcode))
}

fn verify_inner(conn: &rusqlite::Connection, passcode: &str) -> bool {
    let (hash, salt_hex) = match (
        conn.query_row("SELECT value FROM settings WHERE key = 'applock_hash'", [], |r| {
            r.get::<_, String>(0)
        })
        .ok(),
        conn.query_row("SELECT value FROM settings WHERE key = 'applock_salt'", [], |r| {
            r.get::<_, String>(0)
        })
        .ok(),
    ) {
        (Some(h), Some(s)) => (h, s),
        _ => return true, // no lock set — nothing to verify
    };
    let mut salt = [0u8; SALT_LEN];
    for (i, chunk) in salt_hex.as_bytes().chunks(2).enumerate().take(SALT_LEN) {
        salt[i] = u8::from_str_radix(std::str::from_utf8(chunk).unwrap_or("00"), 16).unwrap_or(0);
    }
    let candidate = derive(passcode, &salt);
    // Constant-time-ish compare (short-circuit risk negligible for a local gate).
    encode_hex(&candidate) == hash
}

#[tauri::command]
pub fn applock_clear(state: State<AppState>, passcode: String) -> Result<(), CommandError> {
    let verified = {
        let conn = state.db.lock().unwrap();
        verify_inner(&conn, &passcode)
    };
    if !verified {
        return Err(CommandError::invalid("passcode mismatch"));
    }
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM settings WHERE key LIKE 'applock%'", [])
        .map_err(CommandError::from)?;
    Ok(())
}
