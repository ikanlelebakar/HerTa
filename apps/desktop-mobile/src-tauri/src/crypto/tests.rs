use std::sync::{Arc, Mutex};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::Connection;
use serde_json::Value;

use super::envelope::{decrypt_payload, encrypt_payload, PayloadKind};
use super::InMemorySecretStore;
use super::secret_store::{
    FallbackSecretStore, FileSecretStore, SecretStore, VAULT_FALLBACK_CONFIG_KEY,
};
use super::vault::{
    create_vault, create_vault_with_params, decode_recovery_key, encode_recovery_key,
    unlock_with_passphrase, unlock_with_recovery_key, verify_key_check, KdfParams,
};

fn migrated_connection() -> Connection {
    let mut connection = crate::db::connection::open_in_memory().expect("open memory");
    crate::db::migrations::run(&mut connection).expect("run migrations");
    connection
}

struct FailingSecretStore;

impl SecretStore for FailingSecretStore {
    fn save_secret(&self, _key: &str, _secret: &[u8]) -> Result<(), String> {
        Err("keyring unavailable".to_string())
    }

    fn load_secret(&self, _key: &str) -> Result<Option<Vec<u8>>, String> {
        Err("keyring unavailable".to_string())
    }

    fn delete_secret(&self, _key: &str) -> Result<(), String> {
        Err("keyring unavailable".to_string())
    }
}

#[test]
fn vault_passphrase_roundtrip_rejects_wrong_passphrase_and_tampering() {
    let created = create_vault_with_params("correct horse", KdfParams::fast_for_tests())
        .expect("create vault");
    assert_eq!(created.header.format_version, 1);
    assert_eq!(created.header.kdf.algorithm, "argon2id");
    assert_eq!(created.header.kdf.mem_kib, 256);
    assert_eq!(created.header.kdf.iterations, 1);
    assert_eq!(created.header.kdf.parallelism, 1);

    let serialized = serde_json::to_value(&created.header).expect("serialize header");
    assert!(serialized.get("format_version").is_some());
    assert!(serialized.get("wrapped_dek_nonce_b64").is_some());
    assert!(serialized.get("key_check_ct_b64").is_some());

    let dek = unlock_with_passphrase(&created.header, "correct horse").expect("unlock");
    assert_eq!(*dek, *created.dek);
    verify_key_check(&dek, &created.header).expect("key check");

    assert!(unlock_with_passphrase(&created.header, "wrong passphrase").is_err());
    assert!(create_vault_with_params("", KdfParams::fast_for_tests()).is_err());

    let mut tampered_ct = created.header.clone();
    let mut ciphertext = STANDARD
        .decode(&tampered_ct.wrapped_dek_ct_b64)
        .expect("decode");
    ciphertext[0] ^= 0x01;
    tampered_ct.wrapped_dek_ct_b64 = STANDARD.encode(ciphertext);
    assert!(unlock_with_passphrase(&tampered_ct, "correct horse").is_err());

    let mut tampered_check = created.header.clone();
    let mut check = STANDARD
        .decode(&tampered_check.key_check_ct_b64)
        .expect("decode");
    check[0] ^= 0x01;
    tampered_check.key_check_ct_b64 = STANDARD.encode(check);
    assert!(unlock_with_passphrase(&tampered_check, "correct horse").is_err());

    let mut tampered_aad = created.header.clone();
    tampered_aad.vault_id = "another-vault".to_string();
    assert!(unlock_with_passphrase(&tampered_aad, "correct horse").is_err());
}

#[test]
fn create_vault_uses_production_argon2id_parameters() {
    assert_eq!(KdfParams::production().mem_kib, 65_536);
    assert_eq!(KdfParams::production().iterations, 3);
    assert_eq!(KdfParams::production().parallelism, 1);

    let created = create_vault("production passphrase").expect("create production vault");
    assert_eq!(created.header.kdf.mem_kib, 65_536);
    assert_eq!(created.header.kdf.iterations, 3);
    assert_eq!(created.header.kdf.parallelism, 1);
    let dek = unlock_with_passphrase(&created.header, "production passphrase").expect("unlock");
    assert_eq!(*dek, *created.dek);
}

#[test]
fn recovery_key_roundtrips_and_rejects_corruption_or_wrong_vault() {
    let created = create_vault_with_params("passphrase", KdfParams::fast_for_tests())
        .expect("create vault");
    assert!(created.recovery_key.starts_with("HERTA-"));
    let decoded = decode_recovery_key(&created.recovery_key).expect("decode recovery key");
    assert_eq!(*decoded, *created.dek);
    assert_eq!(
        encode_recovery_key(&created.dek),
        created.recovery_key
    );

    let unlocked = unlock_with_recovery_key(&created.header, &created.recovery_key)
        .expect("unlock recovery");
    assert_eq!(*unlocked, *created.dek);

    let spaced_lower = format!(
        "  {}  ",
        created.recovery_key.to_ascii_lowercase()
    );
    let normalized =
        unlock_with_recovery_key(&created.header, &spaced_lower).expect("normalized key");
    assert_eq!(*normalized, *created.dek);

    let mut corrupted = created.recovery_key.clone();
    let last = corrupted.pop().unwrap();
    corrupted.push(if last == 'A' { 'B' } else { 'A' });
    assert!(decode_recovery_key(&corrupted).is_err());

    let other = create_vault_with_params("other", KdfParams::fast_for_tests()).expect("other vault");
    assert!(unlock_with_recovery_key(&created.header, &other.recovery_key).is_err());
}

#[test]
fn envelope_roundtrips_compresses_and_authenticates_metadata() {
    let created = create_vault_with_params("passphrase", KdfParams::fast_for_tests())
        .expect("create vault");
    let dek = &created.dek;
    let plaintext = br#"{"ops":[{"note":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]}"#;
    let envelope = encrypt_payload(dek, PayloadKind::Delta, &created.header.vault_id, plaintext)
        .expect("encrypt");
    assert_eq!(envelope.magic, "HERTA_ENC");
    assert_eq!(envelope.version, 1);
    assert_eq!(envelope.kind, PayloadKind::Delta);
    assert_eq!(envelope.compression, "gzip");
    assert_eq!(envelope.vault_id, created.header.vault_id);
    assert_eq!(
        serde_json::to_value(&envelope).unwrap()["kind"],
        Value::String("DELTA".to_string())
    );
    assert_eq!(
        serde_json::to_value(PayloadKind::Snapshot).unwrap(),
        Value::String("SNAPSHOT".to_string())
    );
    assert!(envelope.ciphertext_b64.len() < plaintext.len());

    let decrypted = decrypt_payload(dek, &envelope).expect("decrypt");
    assert_eq!(decrypted, plaintext);

    let second = encrypt_payload(dek, PayloadKind::Delta, &created.header.vault_id, plaintext)
        .expect("encrypt again");
    assert_ne!(second.nonce_b64, envelope.nonce_b64);
    assert_ne!(second.ciphertext_b64, envelope.ciphertext_b64);

    let mut tampered_ct = envelope.clone();
    let mut bytes = STANDARD.decode(&tampered_ct.ciphertext_b64).unwrap();
    bytes[0] ^= 0x01;
    tampered_ct.ciphertext_b64 = STANDARD.encode(bytes);
    assert!(decrypt_payload(dek, &tampered_ct).is_err());

    let mut tampered_kind = envelope.clone();
    tampered_kind.kind = PayloadKind::Snapshot;
    assert!(decrypt_payload(dek, &tampered_kind).is_err());

    let mut tampered_vault = envelope.clone();
    tampered_vault.vault_id = "different-vault".to_string();
    assert!(decrypt_payload(dek, &tampered_vault).is_err());

    let mut tampered_magic = envelope.clone();
    tampered_magic.magic = "WRONG".to_string();
    assert!(decrypt_payload(dek, &tampered_magic).is_err());

    assert!(decrypt_payload(&[0u8; 32], &envelope).is_err());
}

#[test]
fn fallback_secret_store_uses_sqlite_only_when_primary_fails() {
    let connection = Arc::new(Mutex::new(migrated_connection()));
    let fallback = FallbackSecretStore::new(
        Some(Arc::new(FailingSecretStore)),
        Arc::clone(&connection),
    );
    fallback.save_secret("vault_dek", b"secret-key").expect("save fallback");
    assert!(fallback.using_keyring_fallback());
    assert_eq!(
        fallback.load_secret("vault_dek").expect("load"),
        Some(b"secret-key".to_vec())
    );

    {
        let connection = connection.lock().expect("lock connection");
        let spec = crate::db::schema_allowlist::find_table("localConfig").unwrap();
        let row = crate::db::commands::select_row(&connection, spec, VAULT_FALLBACK_CONFIG_KEY)
            .expect("read row")
            .expect("fallback row exists");
        assert!(row["value_json"].as_str().unwrap().contains("vault_dek"));
    }

    fallback.delete_secret("vault_dek").expect("delete");
    assert_eq!(fallback.load_secret("vault_dek").expect("load deleted"), None);

    let primary = Arc::new(InMemorySecretStore::new());
    let working = FallbackSecretStore::new(Some(Arc::clone(&primary) as Arc<dyn SecretStore>), Arc::clone(&connection));
    working.save_secret("vault_dek", b"primary-secret").expect("save primary");
    assert!(!working.using_keyring_fallback());
    assert!(primary.contains("vault_dek"));
    assert_eq!(
        working.load_secret("vault_dek").expect("load primary"),
        Some(b"primary-secret".to_vec())
    );
    let connection = connection.lock().expect("lock connection");
    let spec = crate::db::schema_allowlist::find_table("localConfig").unwrap();
    assert!(
        crate::db::commands::select_row(&connection, spec, VAULT_FALLBACK_CONFIG_KEY)
            .expect("read row")
            .is_none()
    );
}

#[test]
fn file_secret_store_roundtrips_overwrites_deletes_and_handles_missing_keys() {
    let unique = format!(
        "herta-file-secret-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let dir = std::env::temp_dir().join(unique);
    let store = FileSecretStore::new(&dir);

    assert!(!store.using_keyring_fallback());
    assert_eq!(store.load_secret("missing").expect("load missing"), None);
    store.delete_secret("missing").expect("delete missing is ok");

    store.save_secret("vault_dek", b"first-secret").expect("save");
    assert_eq!(
        store.load_secret("vault_dek").expect("load"),
        Some(b"first-secret".to_vec())
    );

    store.save_secret("vault_dek", b"overwritten-secret").expect("overwrite");
    assert_eq!(
        store.load_secret("vault_dek").expect("load overwritten"),
        Some(b"overwritten-secret".to_vec())
    );

    store.save_secret("plugin_secret:demo:token", b"tok-123").expect("save second");
    assert_eq!(
        store.load_secret("plugin_secret:demo:token").expect("load second"),
        Some(b"tok-123".to_vec())
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(dir.join("herta_secrets.json"))
            .expect("secret file metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
    }

    store.delete_secret("vault_dek").expect("delete first");
    assert_eq!(store.load_secret("vault_dek").expect("load deleted"), None);
    assert_eq!(
        store.load_secret("plugin_secret:demo:token").expect("second remains"),
        Some(b"tok-123".to_vec())
    );

    store.delete_secret("plugin_secret:demo:token").expect("delete last");
    assert!(!dir.join("herta_secrets.json").exists());

    let _ = std::fs::remove_dir_all(&dir);
}
