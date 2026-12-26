//! Gzip + AES-256-GCM encrypted payload envelopes.

use std::io::{Read, Write};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};

pub const ENVELOPE_MAGIC: &str = "HERTA_ENC";
pub const ENVELOPE_VERSION: u32 = 1;
pub const MAX_DECOMPRESSED_BYTES: usize = 64 * 1024 * 1024;
const ENVELOPE_COMPRESSION: &str = "gzip";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum PayloadKind {
    Delta,
    Snapshot,
}

impl PayloadKind {
    pub fn as_str(self) -> &'static str {
        match self {
            PayloadKind::Delta => "DELTA",
            PayloadKind::Snapshot => "SNAPSHOT",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EncryptedEnvelope {
    pub magic: String,
    pub version: u32,
    pub kind: PayloadKind,
    pub vault_id: String,
    pub compression: String,
    pub nonce_b64: String,
    pub ciphertext_b64: String,
}

fn envelope_aad(kind: &str, vault_id: &str, nonce_b64: &str) -> Vec<u8> {
    format!("{ENVELOPE_MAGIC}|{ENVELOPE_VERSION}|{kind}|{vault_id}|{nonce_b64}").into_bytes()
}

fn decode_nonce(value: &str) -> Result<[u8; 12], String> {
    let bytes = STANDARD
        .decode(value)
        .map_err(|_| "Invalid base64 envelope nonce".to_string())?;
    if bytes.len() != 12 {
        return Err("Envelope nonce must be 96 bits".to_string());
    }
    let mut nonce = [0u8; 12];
    nonce.copy_from_slice(&bytes);
    Ok(nonce)
}

pub fn encrypt_payload(
    dek: &[u8; 32],
    kind: PayloadKind,
    vault_id: &str,
    plaintext: &[u8],
) -> Result<EncryptedEnvelope, String> {
    if vault_id.trim().is_empty() {
        return Err("Envelope vault_id must not be empty".to_string());
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(plaintext)
        .map_err(|error| format!("Failed to compress payload: {error}"))?;
    let compressed = encoder
        .finish()
        .map_err(|error| format!("Failed to finish payload compression: {error}"))?;

    let mut nonce = [0u8; 12];
    OsRng.fill_bytes(&mut nonce);
    let nonce_b64 = STANDARD.encode(nonce);
    let aad = envelope_aad(kind.as_str(), vault_id, &nonce_b64);
    let cipher = Aes256Gcm::new_from_slice(dek)
        .map_err(|_| "Failed to initialize AES-256-GCM".to_string())?;
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &compressed,
                aad: &aad,
            },
        )
        .map_err(|_| "Payload encryption failed".to_string())?;

    Ok(EncryptedEnvelope {
        magic: ENVELOPE_MAGIC.to_string(),
        version: ENVELOPE_VERSION,
        kind,
        vault_id: vault_id.to_string(),
        compression: ENVELOPE_COMPRESSION.to_string(),
        nonce_b64,
        ciphertext_b64: STANDARD.encode(ciphertext),
    })
}

pub fn decrypt_payload(dek: &[u8; 32], envelope: &EncryptedEnvelope) -> Result<Vec<u8>, String> {
    decrypt_payload_with_limit(dek, envelope, MAX_DECOMPRESSED_BYTES)
}

pub fn decrypt_payload_with_limit(
    dek: &[u8; 32],
    envelope: &EncryptedEnvelope,
    max_decompressed_bytes: usize,
) -> Result<Vec<u8>, String> {
    if envelope.magic != ENVELOPE_MAGIC {
        return Err("Encrypted envelope has invalid magic".to_string());
    }
    if envelope.version != ENVELOPE_VERSION {
        return Err(format!(
            "Unsupported encrypted envelope version {}",
            envelope.version
        ));
    }
    if envelope.compression != ENVELOPE_COMPRESSION {
        return Err(format!(
            "Unsupported encrypted envelope compression '{}'",
            envelope.compression
        ));
    }
    if envelope.vault_id.trim().is_empty() {
        return Err("Encrypted envelope is missing vault_id".to_string());
    }
    let nonce = decode_nonce(&envelope.nonce_b64)?;
    let ciphertext = STANDARD
        .decode(&envelope.ciphertext_b64)
        .map_err(|_| "Invalid base64 envelope ciphertext".to_string())?;
    let aad = envelope_aad(envelope.kind.as_str(), &envelope.vault_id, &envelope.nonce_b64);
    let cipher = Aes256Gcm::new_from_slice(dek)
        .map_err(|_| "Failed to initialize AES-256-GCM".to_string())?;
    let compressed = cipher
        .decrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &ciphertext,
                aad: &aad,
            },
        )
        .map_err(|_| "Encrypted envelope authentication failed".to_string())?;
    let mut decoder = GzDecoder::new(compressed.as_slice())
        .take((max_decompressed_bytes as u64).saturating_add(1));
    let mut plaintext = Vec::new();
    decoder
        .read_to_end(&mut plaintext)
        .map_err(|error| format!("Failed to decompress payload: {error}"))?;
    if plaintext.len() > max_decompressed_bytes {
        return Err(format!(
            "Decrypted payload exceeds maximum allowed size of {max_decompressed_bytes} bytes"
        ));
    }
    Ok(plaintext)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decrypt_payload_enforces_decompressed_size_cap() {
        let dek = [0x42u8; 32];
        let payload = vec![b'A'; 4096];
        let envelope =
            encrypt_payload(&dek, PayloadKind::Delta, "vault-cap-test", &payload).expect("encrypt");

        // Within cap succeeds
        let ok = decrypt_payload_with_limit(&dek, &envelope, 4096).expect("within cap");
        assert_eq!(ok.len(), 4096);

        // Over cap fails with clear size-limit error
        let err = decrypt_payload_with_limit(&dek, &envelope, 1024).expect_err("must reject over cap");
        assert!(err.contains("exceeds maximum allowed size"));
    }
}
