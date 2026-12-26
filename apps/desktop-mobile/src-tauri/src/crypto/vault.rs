//! Vault creation, Argon2id key derivation, recovery keys and unlocking.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::sync::hlc;

pub const VAULT_FORMAT_VERSION: u32 = 1;
const VAULT_AAD_PREFIX: &str = "herta-vault-v1:";
const KEY_CHECK_AAD_PREFIX: &str = "herta-key-check-v1:";
const KEY_CHECK_PREFIX: &str = "HERTA_VAULT_OK:";
const RECOVERY_PREFIX: &str = "HERTA";
const BASE32_ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KdfParams {
    pub mem_kib: u32,
    pub iterations: u32,
    pub parallelism: u32,
}

impl KdfParams {
    /// Production Argon2id defaults.
    pub const fn production() -> Self {
        Self {
            mem_kib: 65_536,
            iterations: 3,
            parallelism: 1,
        }
    }

    /// Cheap parameters for unit tests only.
    #[cfg(test)]
    pub const fn fast_for_tests() -> Self {
        Self {
            mem_kib: 256,
            iterations: 1,
            parallelism: 1,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VaultKdf {
    pub algorithm: String,
    pub salt_b64: String,
    pub mem_kib: u32,
    pub iterations: u32,
    pub parallelism: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VaultHeader {
    pub format_version: u32,
    pub vault_id: String,
    pub kdf: VaultKdf,
    pub wrapped_dek_nonce_b64: String,
    pub wrapped_dek_ct_b64: String,
    pub key_check_nonce_b64: String,
    pub key_check_ct_b64: String,
    pub created_at: String,
}

pub struct CreatedVault {
    pub header: VaultHeader,
    pub recovery_key: String,
    pub dek: Zeroizing<[u8; 32]>,
}

fn random_bytes<const N: usize>() -> [u8; N] {
    let mut output = [0u8; N];
    OsRng.fill_bytes(&mut output);
    output
}

fn random_uuid_v4() -> String {
    let bytes = random_bytes::<16>();
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-4{:01x}{:02x}-{:01x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0],
        bytes[1],
        bytes[2],
        bytes[3],
        bytes[4],
        bytes[5],
        bytes[6] & 0x0f,
        bytes[7],
        (bytes[8] & 0x3f) | 0x80,
        bytes[9],
        bytes[10],
        bytes[11],
        bytes[12],
        bytes[13],
        bytes[14],
        bytes[15],
    )
}

fn aes_encrypt(key: &[u8; 32], nonce: &[u8; 12], aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|_| "Failed to initialize AES-256-GCM".to_string())?;
    cipher
        .encrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| "AES-256-GCM encryption failed".to_string())
}

fn aes_decrypt(key: &[u8; 32], nonce: &[u8; 12], aad: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|_| "Failed to initialize AES-256-GCM".to_string())?;
    cipher
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .map_err(|_| "AES-256-GCM authentication failed".to_string())
}

fn decode_nonce(value: &str) -> Result<[u8; 12], String> {
    let bytes = STANDARD
        .decode(value)
        .map_err(|_| "Invalid base64 nonce in vault header".to_string())?;
    if bytes.len() != 12 {
        return Err("Vault header nonce must be 96 bits".to_string());
    }
    let mut nonce = [0u8; 12];
    nonce.copy_from_slice(&bytes);
    Ok(nonce)
}

fn derive_kek(passphrase: &str, salt: &[u8], params: KdfParams) -> Result<Zeroizing<[u8; 32]>, String> {
    let argon_params = Params::new(
        params.mem_kib,
        params.iterations,
        params.parallelism,
        Some(32),
    )
    .map_err(|error| format!("Invalid Argon2id parameters: {error}"))?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, argon_params);
    let mut key = Zeroizing::new([0u8; 32]);
    argon
        .hash_password_into(passphrase.as_bytes(), salt, &mut key[..])
        .map_err(|error| format!("Argon2id key derivation failed: {error}"))?;
    Ok(key)
}

fn wrapped_dek_aad(vault_id: &str) -> String {
    format!("{VAULT_AAD_PREFIX}{vault_id}")
}

fn key_check_aad(vault_id: &str) -> String {
    format!("{KEY_CHECK_AAD_PREFIX}{vault_id}")
}

fn key_check_plaintext(vault_id: &str) -> String {
    format!("{KEY_CHECK_PREFIX}{vault_id}")
}

pub fn verify_key_check(dek: &[u8; 32], header: &VaultHeader) -> Result<(), String> {
    let nonce = decode_nonce(&header.key_check_nonce_b64)?;
    let ciphertext = STANDARD
        .decode(&header.key_check_ct_b64)
        .map_err(|_| "Invalid base64 key check ciphertext".to_string())?;
    let aad = key_check_aad(&header.vault_id);
    let plaintext = aes_decrypt(dek, &nonce, aad.as_bytes(), &ciphertext)
        .map_err(|_| "Vault key check failed".to_string())?;
    let expected = key_check_plaintext(&header.vault_id);
    if plaintext.as_slice() != expected.as_bytes() {
        return Err("Vault key check failed".to_string());
    }
    Ok(())
}

pub fn create_vault(passphrase: &str) -> Result<CreatedVault, String> {
    create_vault_with_params(passphrase, KdfParams::production())
}

pub fn create_vault_with_params(passphrase: &str, params: KdfParams) -> Result<CreatedVault, String> {
    if passphrase.is_empty() {
        return Err("Passphrase must not be empty".to_string());
    }
    let vault_id = random_uuid_v4();
    let salt = random_bytes::<16>();
    let salt_b64 = STANDARD.encode(salt);
    let kek = derive_kek(passphrase, &salt, params)?;

    let dek = Zeroizing::new(random_bytes::<32>());
    let wrap_nonce = random_bytes::<12>();
    let wrap_aad = wrapped_dek_aad(&vault_id);
    let wrapped_ct = aes_encrypt(&kek, &wrap_nonce, wrap_aad.as_bytes(), &dek[..])?;

    let check_nonce = random_bytes::<12>();
    let check_plaintext = key_check_plaintext(&vault_id);
    let check_aad = key_check_aad(&vault_id);
    let check_ct = aes_encrypt(
        &dek,
        &check_nonce,
        check_aad.as_bytes(),
        check_plaintext.as_bytes(),
    )?;

    let recovery_key = encode_recovery_key(&dek);
    let header = VaultHeader {
        format_version: VAULT_FORMAT_VERSION,
        vault_id,
        kdf: VaultKdf {
            algorithm: "argon2id".to_string(),
            salt_b64,
            mem_kib: params.mem_kib,
            iterations: params.iterations,
            parallelism: params.parallelism,
        },
        wrapped_dek_nonce_b64: STANDARD.encode(wrap_nonce),
        wrapped_dek_ct_b64: STANDARD.encode(wrapped_ct),
        key_check_nonce_b64: STANDARD.encode(check_nonce),
        key_check_ct_b64: STANDARD.encode(check_ct),
        created_at: hlc::now_iso(),
    };

    Ok(CreatedVault {
        header,
        recovery_key,
        dek,
    })
}

pub fn unlock_with_passphrase(
    header: &VaultHeader,
    passphrase: &str,
) -> Result<Zeroizing<[u8; 32]>, String> {
    if header.format_version != VAULT_FORMAT_VERSION {
        return Err(format!(
            "Unsupported vault format version {}",
            header.format_version
        ));
    }
    if header.kdf.algorithm != "argon2id" {
        return Err(format!("Unsupported KDF '{}'", header.kdf.algorithm));
    }
    let salt = STANDARD
        .decode(&header.kdf.salt_b64)
        .map_err(|_| "Invalid base64 KDF salt".to_string())?;
    let params = KdfParams {
        mem_kib: header.kdf.mem_kib,
        iterations: header.kdf.iterations,
        parallelism: header.kdf.parallelism,
    };
    let kek = derive_kek(passphrase, &salt, params)?;
    let nonce = decode_nonce(&header.wrapped_dek_nonce_b64)?;
    let ciphertext = STANDARD
        .decode(&header.wrapped_dek_ct_b64)
        .map_err(|_| "Invalid base64 wrapped DEK".to_string())?;
    let aad = wrapped_dek_aad(&header.vault_id);
    let dek_bytes = Zeroizing::new(
        aes_decrypt(&kek, &nonce, aad.as_bytes(), &ciphertext)
            .map_err(|_| "Invalid passphrase or corrupted vault header".to_string())?,
    );
    if dek_bytes.len() != 32 {
        return Err("Unwrapped DEK has invalid length".to_string());
    }
    let mut dek = Zeroizing::new([0u8; 32]);
    dek.copy_from_slice(&dek_bytes);
    verify_key_check(&dek, header)?;
    Ok(dek)
}

pub fn unlock_with_recovery_key(
    header: &VaultHeader,
    recovery_key: &str,
) -> Result<Zeroizing<[u8; 32]>, String> {
    if header.format_version != VAULT_FORMAT_VERSION {
        return Err(format!(
            "Unsupported vault format version {}",
            header.format_version
        ));
    }
    let dek = decode_recovery_key(recovery_key)?;
    verify_key_check(&dek, header)?;
    Ok(dek)
}

fn crc16(data: &[u8]) -> u16 {
    let mut crc: u16 = 0xFFFF;
    for byte in data {
        crc ^= u16::from(*byte) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 {
                (crc << 1) ^ 0x1021
            } else {
                crc << 1
            };
        }
    }
    crc
}

fn base32_encode_nopad(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() * 8 + 4) / 5);
    let mut buffer: u32 = 0;
    let mut bits: u32 = 0;
    for byte in data {
        buffer = (buffer << 8) | u32::from(*byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            let index = ((buffer >> bits) & 0x1f) as usize;
            out.push(BASE32_ALPHABET[index] as char);
        }
    }
    if bits > 0 {
        let index = ((buffer << (5 - bits)) & 0x1f) as usize;
        out.push(BASE32_ALPHABET[index] as char);
    }
    out
}

fn base32_decode_nopad(text: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(text.len() * 5 / 8);
    let mut buffer: u32 = 0;
    let mut bits: u32 = 0;
    for ch in text.bytes() {
        let value = match ch {
            b'A'..=b'Z' => ch - b'A',
            b'2'..=b'7' => ch - b'2' + 26,
            _ => return Err("Recovery key contains invalid Base32 characters".to_string()),
        };
        buffer = (buffer << 5) | u32::from(value);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xff) as u8);
        }
    }
    if bits >= 5 || (bits > 0 && (buffer & ((1 << bits) - 1)) != 0) {
        return Err("Recovery key has invalid Base32 padding".to_string());
    }
    Ok(out)
}

pub fn encode_recovery_key(dek: &[u8; 32]) -> String {
    let mut payload = [0u8; 34];
    payload[..32].copy_from_slice(dek);
    let checksum = crc16(dek).to_be_bytes();
    payload[32] = checksum[0];
    payload[33] = checksum[1];
    let encoded = base32_encode_nopad(&payload);
    let mut grouped = String::with_capacity(encoded.len() + 16);
    grouped.push_str(RECOVERY_PREFIX);
    for chunk in encoded.as_bytes().chunks(4) {
        grouped.push('-');
        grouped.push_str(std::str::from_utf8(chunk).unwrap_or_default());
    }
    grouped
}

pub fn decode_recovery_key(recovery_key: &str) -> Result<Zeroizing<[u8; 32]>, String> {
    let compact: String = recovery_key
        .chars()
        .filter(|ch| !ch.is_whitespace() && *ch != '-')
        .collect::<String>()
        .to_ascii_uppercase();
    let body = compact
        .strip_prefix(RECOVERY_PREFIX)
        .unwrap_or(compact.as_str());
    if body.is_empty() {
        return Err("Recovery key is empty".to_string());
    }
    let decoded = base32_decode_nopad(body)?;
    if decoded.len() != 34 {
        return Err("Recovery key has invalid length".to_string());
    }
    let expected = crc16(&decoded[..32]).to_be_bytes();
    if decoded[32] != expected[0] || decoded[33] != expected[1] {
        return Err("Recovery key checksum mismatch".to_string());
    }
    let mut dek = Zeroizing::new([0u8; 32]);
    dek.copy_from_slice(&decoded[..32]);
    Ok(dek)
}
