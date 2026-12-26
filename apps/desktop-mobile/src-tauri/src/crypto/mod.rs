//! Stage 3C-1 pure-Rust E2EE vault, payload envelopes and secret storage.
//!
//! Local-only primitives: Argon2id key derivation, AES-256-GCM wrapping and
//! payload encryption, gzip compression, recovery keys and keychain caching.
//! Cloud transport/OAuth belong to Stage 3C-2 and are not part of this module.

pub mod envelope;
pub mod secret_store;
pub mod vault;

pub use envelope::{decrypt_payload, encrypt_payload, EncryptedEnvelope, PayloadKind};
#[cfg(any(target_os = "android", test))]
pub use secret_store::FileSecretStore;
#[cfg(not(target_os = "android"))]
pub use secret_store::{FallbackSecretStore, OsKeyringSecretStore};
pub use secret_store::SecretStore;
#[cfg(test)]
pub use secret_store::InMemorySecretStore;
pub use vault::{
    create_vault, unlock_with_passphrase, unlock_with_recovery_key, verify_key_check, VaultHeader,
};

#[cfg(test)]
mod tests;
