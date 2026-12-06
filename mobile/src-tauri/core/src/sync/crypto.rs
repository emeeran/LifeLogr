//! Sync crypto — byte-exact Rust ports of the desktop's primitives
//! (`app/services/sync_service.py` codec + `encryption_service.py` KDFs).
//!
//! Cross-language vectors live in `tests/sync_roundtrip.rs`: every primitive
//! here is pinned against a digest the desktop's Python computes.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::Aes256Gcm;
use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

/// PBKDF2-HMAC-SHA256, 600k iterations, 32 bytes — `derive_pairing_secret`.
/// (~0.5s on a phone; called only at pairing and session-open.)
pub fn derive_pairing_secret(code: &str, salt_hex: &str) -> Result<[u8; 32], String> {
    let salt = hex::decode(salt_hex).map_err(|e| format!("bad pairing salt: {e}"))?;
    let mut out = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(code.as_bytes(), &salt, 600_000, &mut out);
    Ok(out)
}

/// HMAC-SHA256(secret, message) hex — `proof_of`.
pub fn proof_of(secret: &[u8], message: &str) -> String {
    use hmac::digest::KeyInit;
    let mut mac =
        <Hmac<Sha256> as KeyInit>::new_from_slice(secret).expect("HMAC accepts any key length");
    mac.update(message.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// HKDF-SHA256(ikm, salt=client‖server, info, 32) — `hkdf_session_key`.
pub fn hkdf_session_key(secret: &[u8], client_nonce: &[u8], server_nonce: &[u8]) -> [u8; 32] {
    let mut salt = Vec::with_capacity(client_nonce.len() + server_nonce.len());
    salt.extend_from_slice(client_nonce);
    salt.extend_from_slice(server_nonce);
    let hk = hkdf::Hkdf::<Sha256>::new(Some(&salt), secret);
    let mut key = [0u8; 32];
    hk.expand(b"lifelogr-sync-session-v1", &mut key)
        .expect("32-byte HKDF output is valid");
    key
}

/// Random bytes (nonce material).
pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut buf = vec![0u8; n];
    // getrandom cannot fail on any supported platform (Android's
    // getrandom(2) is always available post-API-20); the fill ignores the
    // impossible error rather than panicking inside the crypto module, and
    // a zero-nonce forgery would fail the envelope's GCM tag anyway.
    let _ = getrandom::getrandom(&mut buf);
    buf
}

/// Seal a JSON payload into the wire envelope — `seal`.
pub fn seal(session_key: &[u8; 32], aad: &str, payload: &serde_json::Value) -> serde_json::Value {
    let nonce = random_bytes(12);
    let pt = serde_json::to_vec(payload).expect("payload serializes");
    let ct = aes_gcm_encrypt(session_key, &nonce, &pt, aad.as_bytes());
    serde_json::json!({
        "v": 1,
        "nonce": b64().encode(&nonce),
        "ct": b64().encode(&ct),
    })
}

/// Open a wire envelope — `open_envelope` (401-shaped error on tamper).
pub fn open_envelope(
    session_key: &[u8; 32],
    aad: &str,
    envelope: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    if envelope.get("v").and_then(|v| v.as_i64()) != Some(1) {
        return Err("unsupported envelope version".into());
    }
    let nonce = b64()
        .decode(envelope.get("nonce").and_then(|v| v.as_str()).unwrap_or(""))
        .map_err(|_| "malformed envelope".to_string())?;
    // Length-check BEFORE the cipher: a nonce ≠ 12 bytes panics inside
    // generic-array's conversion — before the GCM tag check, so it needs no
    // key. The panic would poison the sync RUN_LOCK and brick sync until the
    // app restarts; on plain-HTTP LAN responses anyone can send it.
    if nonce.len() != 12 {
        return Err("malformed envelope".to_string());
    }
    let ct = b64()
        .decode(envelope.get("ct").and_then(|v| v.as_str()).unwrap_or(""))
        .map_err(|_| "malformed envelope".to_string())?;
    let pt = aes_gcm_decrypt(session_key, &nonce, &ct, aad.as_bytes())
        .map_err(|_| "envelope authentication failed".to_string())?;
    serde_json::from_slice(&pt).map_err(|_| "envelope payload is not JSON".to_string())
}

fn aes_gcm_encrypt(key: &[u8; 32], nonce: &[u8], pt: &[u8], aad: &[u8]) -> Vec<u8> {
    let cipher = Aes256Gcm::new_from_slice(key).expect("32-byte key");
    cipher
        .encrypt(nonce.into(), Payload { msg: pt, aad })
        .expect("AES-GCM encryption cannot fail with valid inputs")
}

fn aes_gcm_decrypt(key: &[u8; 32], nonce: &[u8], ct: &[u8], aad: &[u8]) -> Result<Vec<u8>, ()> {
    let cipher = Aes256Gcm::new_from_slice(key).expect("32-byte key");
    cipher
        .decrypt(nonce.into(), Payload { msg: ct, aad })
        .map_err(|_| ())
}

fn b64() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::STANDARD
}

// ── Entry/note at-rest encryption (E7 read parity) ─────────────────────────
//
// The desktop's token format: base64(12-byte nonce ‖ AES-GCM ct), AAD empty;
// the KDF is chosen by the stored `encryption_salt` shape:
//   "v2:<b64>" → scrypt(N=2^15, r=8, p=1)
//   "<b64>"    → PBKDF2-HMAC-SHA256 600k with that per-entry salt
//   None       → PBKDF2 600k with the passphrase-padded deterministic salt

const KDF_V2_PREFIX: &str = "v2:";
const SCRYPT_R: u32 = 8;
const SCRYPT_P: u32 = 1;

/// Derive the at-rest decryption key for a stored salt — `_derive_key_for_decrypt`.
pub fn derive_entry_key(passphrase: &str, stored_salt: Option<&str>) -> Result<[u8; 32], String> {
    let salt_text = stored_salt.unwrap_or("");
    if let Some(b64salt) = salt_text.strip_prefix(KDF_V2_PREFIX) {
        let salt = b64()
            .decode(b64salt)
            .map_err(|_| "invalid v2 salt".to_string())?;
        let mut key = [0u8; 32];
        // ~32 MiB memory, ~0.1–0.3s — the desktop's cost exactly.
        let params =
            scrypt::Params::new(SCRYPT_LOG_N, SCRYPT_R, SCRYPT_P, 32).map_err(|e| e.to_string())?;
        scrypt::scrypt(passphrase.as_bytes(), &salt, &params, &mut key)
            .map_err(|e| format!("scrypt failed: {e}"))?;
        return Ok(key);
    }
    let salt = if salt_text.is_empty() {
        // Oldest legacy: deterministic passphrase-derived salt.
        let mut s = passphrase.as_bytes().to_vec();
        s.resize(32, 0);
        s
    } else {
        b64()
            .decode(salt_text)
            .map_err(|_| "invalid salt".to_string())?
    };
    let mut key = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(passphrase.as_bytes(), &salt, 600_000, &mut key);
    Ok(key)
}

/// Decrypt one at-rest token → plaintext bytes — `_decrypt`.
pub fn decrypt_entry_token(token: &str, key: &[u8; 32]) -> Result<Vec<u8>, String> {
    let raw = b64()
        .decode(token)
        .map_err(|_| "corrupted token".to_string())?;
    if raw.len() < 12 {
        return Err("corrupted token".into());
    }
    aes_gcm_decrypt(key, &raw[..12], &raw[12..], &[])
        .map_err(|_| "Invalid passphrase or corrupted data".to_string())
}

const SCRYPT_LOG_N: u8 = 15;

/// sha256 hex of a byte slice (chunk verification for media).
pub fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    hex::encode(h.finalize())
}

/// Constant-time hex comparison.
pub fn hex_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.bytes()
        .zip(b.bytes())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

/// Encrypt plaintext into the at-rest token format — `_encrypt`:
/// base64(12-byte random nonce ‖ AES-256-GCM ct), empty AAD.
pub fn encrypt_entry_token(plaintext: &[u8], key: &[u8; 32]) -> String {
    let nonce = random_bytes(12);
    let ct = aes_gcm_encrypt(key, &nonce, plaintext, &[]);
    let mut raw = nonce;
    raw.extend_from_slice(&ct);
    b64().encode(&raw)
}

/// A fresh scrypt v2 salt: 16 random bytes in the wire form "v2:<b64>".
pub fn fresh_v2_salt() -> String {
    format!("{KDF_V2_PREFIX}{}", b64().encode(random_bytes(16)))
}

/// The free-text selection envelope: `v2:<b64 salt>:<b64 nonce+ct>` — a
/// selection has no DB row to keep its KDF salt in, so a fresh scrypt salt
/// travels inside the envelope (`EncryptionService.encrypt_free_text`).
pub fn encrypt_free_text_envelope(text: &[u8], passphrase: &str) -> Result<String, String> {
    let salt = random_bytes(16);
    let salt_text = format!("{KDF_V2_PREFIX}{}", b64().encode(&salt));
    let key = derive_entry_key(passphrase, Some(&salt_text))?;
    let token = encrypt_entry_token(text, &key);
    Ok(format!("{KDF_V2_PREFIX}{}:{}", b64().encode(&salt), token))
}

/// Decrypt a free-text envelope; legacy (salt-less) tokens fall back to the
/// deterministic KDF so previously-encrypted selections stay readable.
pub fn decrypt_free_text_envelope(envelope: &str, passphrase: &str) -> Result<Vec<u8>, String> {
    if let Some(rest) = envelope.strip_prefix(KDF_V2_PREFIX) {
        if let Some((salt_b64, token)) = rest.split_once(':') {
            let salt_text = format!("{KDF_V2_PREFIX}{salt_b64}");
            let key = derive_entry_key(passphrase, Some(&salt_text))?;
            return decrypt_entry_token(token, &key);
        }
    }
    // Legacy envelope: base64 nonce+ct with the deterministic-salt KDF.
    let key = derive_entry_key(passphrase, None)?;
    decrypt_entry_token(envelope, &key)
}
