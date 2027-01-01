use aes_gcm::{aead::{Aead, KeyInit, Payload}, Aes256Gcm, Nonce};
use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine as _};
use keyring::{Entry, Error as KeyringError};
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::PathBuf};
use thiserror::Error;

pub mod scrub;
use scrub::{restrict_dir_0700, restrict_file_0600, volatile_zero, ZeroizingBytes, ZeroizingKey};

const SERVICE: &str = "com.adriansmindos.provider-vault";
const MAX_PAYLOAD_BYTES: usize = 10 * 1024 * 1024;

fn keyring_error(error: KeyringError) -> VaultError { VaultError::Credential(error.to_string()) }

#[derive(Debug, Error)]
pub enum VaultError {
    #[error("invalid provider identifier")]
    InvalidProvider,
    #[error("provider vault does not exist")]
    Missing,
    #[error("provider vault key is missing; encrypted data was preserved")]
    KeyMissing,
    #[error("provider vault is corrupt or unsupported; it was not deleted")]
    Corrupt,
    #[error("provider vault exceeds the configured size limit")]
    TooLarge,
    #[error("secure credential store failed: {0}")]
    Credential(String),
    #[error("vault I/O failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("vault serialization failed: {0}")]
    Serialization(#[from] serde_json::Error),
    #[error("vault encryption or authentication failed")]
    Cryptography,
}

pub trait VaultKeyProvider: Send + Sync {
    fn get_key(&self, provider_id: &str) -> Result<[u8; 32], VaultError>;
    fn get_or_create_key(&self, provider_id: &str) -> Result<[u8; 32], VaultError>;
    fn delete_key(&self, provider_id: &str) -> Result<(), VaultError>;
}

/// Uses the OS-native credential store: macOS Keychain, Windows Credential Manager,
/// and Linux Secret Service. Failure to access the store is fail-closed.
#[derive(Default)]
pub struct OsKeyringKeyProvider;

impl VaultKeyProvider for OsKeyringKeyProvider {
    fn get_key(&self, provider_id: &str) -> Result<[u8; 32], VaultError> {
        validate_provider(provider_id)?;
        let entry = Entry::new(SERVICE, provider_id).map_err(keyring_error)?;
        match entry.get_secret() {
            Ok(mut bytes) => {
                let result = if bytes.len() == 32 {
                    let mut key = [0_u8; 32];
                    key.copy_from_slice(&bytes);
                    Ok(key)
                } else {
                    Err(VaultError::Credential("stored provider key is not 256 bits".into()))
                };
                volatile_zero(&mut bytes);
                result
            }
            Err(KeyringError::NoEntry) => Err(VaultError::KeyMissing),
            Err(error) => Err(keyring_error(error)),
        }
    }

    fn get_or_create_key(&self, provider_id: &str) -> Result<[u8; 32], VaultError> {
        match self.get_key(provider_id) {
            Ok(key) => return Ok(key),
            Err(VaultError::KeyMissing) => {}
            Err(error) => return Err(error),
        }
        let entry = Entry::new(SERVICE, provider_id).map_err(keyring_error)?;
        let mut key = [0_u8; 32];
        getrandom::getrandom(&mut key).map_err(|error| VaultError::Credential(error.to_string()))?;
        let set_result = entry.set_secret(&key).map_err(keyring_error);
        if let Err(error) = set_result {
            volatile_zero(&mut key);
            return Err(error);
        }
        Ok(key)
    }

    fn delete_key(&self, provider_id: &str) -> Result<(), VaultError> {
        validate_provider(provider_id)?;
        let entry = Entry::new(SERVICE, provider_id).map_err(keyring_error)?;
        match entry.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(error) => Err(keyring_error(error)),
        }
    }
}
#[derive(Serialize, Deserialize)]
struct EncryptedDocument {
    format: String,
    version: u8,
    provider_id: String,
    nonce: String,
    ciphertext: String,
}

pub struct ProviderVaultStore<K: VaultKeyProvider> {
    root: PathBuf,
    keys: K,
}

impl<K: VaultKeyProvider> ProviderVaultStore<K> {
    pub fn new(root: impl Into<PathBuf>, keys: K) -> Result<Self, VaultError> {
        let root = root.into();
        fs::create_dir_all(&root)?;
        restrict_dir_0700(&root)?;
        Ok(Self { root, keys })
    }

    pub fn write(&self, provider_id: &str, plaintext: &[u8]) -> Result<(), VaultError> {
        validate_provider(provider_id)?;
        if plaintext.len() > MAX_PAYLOAD_BYTES { return Err(VaultError::TooLarge); }
        let target = self.path(provider_id);
        let key = ZeroizingKey::new(if target.exists() { self.keys.get_key(provider_id)? } else { self.keys.get_or_create_key(provider_id)? });
        let cipher = Aes256Gcm::new_from_slice(key.as_bytes()).map_err(|_| VaultError::Cryptography)?;
        let mut nonce_bytes = [0_u8; 12];
        getrandom::getrandom(&mut nonce_bytes).map_err(|_| VaultError::Cryptography)?;
        let aad = associated_data(provider_id);
        let ciphertext = cipher.encrypt(Nonce::from_slice(&nonce_bytes), Payload { msg: plaintext, aad: &aad })
            .map_err(|_| VaultError::Cryptography)?;
        let document = EncryptedDocument {
            format: "adrian-mindos-provider-vault".into(),
            version: 1,
            provider_id: provider_id.into(),
            nonce: STANDARD_NO_PAD.encode(nonce_bytes),
            ciphertext: STANDARD_NO_PAD.encode(ciphertext),
        };
        let bytes = serde_json::to_vec(&document)?;
        let mut temporary = tempfile::NamedTempFile::new_in(&self.root)?;
        restrict_file_0600(temporary.path())?;
        temporary.write_all(&bytes)?;
        temporary.persist(&target).map_err(|error| VaultError::Io(error.error))?;
        restrict_file_0600(&target)?;
        Ok(())
    }

    pub fn read(&self, provider_id: &str) -> Result<Vec<u8>, VaultError> {
        validate_provider(provider_id)?;
        let target = self.path(provider_id);
        if !target.is_file() { return Err(VaultError::Missing); }
        let bytes = fs::read(&target)?;
        if bytes.len() > MAX_PAYLOAD_BYTES * 2 { return Err(VaultError::TooLarge); }
        let document: EncryptedDocument = serde_json::from_slice(&bytes).map_err(|_| VaultError::Corrupt)?;
        if document.format != "adrian-mindos-provider-vault" || document.version != 1 || document.provider_id != provider_id {
            return Err(VaultError::Corrupt);
        }
        let nonce = STANDARD_NO_PAD.decode(document.nonce).map_err(|_| VaultError::Corrupt)?;
        let ciphertext = STANDARD_NO_PAD.decode(document.ciphertext).map_err(|_| VaultError::Corrupt)?;
        if nonce.len() != 12 || ciphertext.is_empty() { return Err(VaultError::Corrupt); }
        let key = ZeroizingKey::new(self.keys.get_key(provider_id)?);
        let cipher = Aes256Gcm::new_from_slice(key.as_bytes()).map_err(|_| VaultError::Cryptography)?;
        let plaintext = ZeroizingBytes::new(
            cipher.decrypt(Nonce::from_slice(&nonce), Payload { msg: &ciphertext, aad: &associated_data(provider_id) })
                .map_err(|_| VaultError::Corrupt)?,
        );
        if plaintext.len() > MAX_PAYLOAD_BYTES { return Err(VaultError::TooLarge); }
        Ok(plaintext.as_slice().to_vec())
    }

    pub fn remove(&self, provider_id: &str) -> Result<(), VaultError> {
        validate_provider(provider_id)?;
        let target = self.path(provider_id);
        if target.exists() { fs::remove_file(target)?; }
        self.keys.delete_key(provider_id)
    }

    fn path(&self, provider_id: &str) -> PathBuf {
        self.root.join(format!("{provider_id}.vault.enc"))
    }
}

fn associated_data(provider_id: &str) -> Vec<u8> {
    format!("adrian-mindos-provider-vault:{provider_id}:1").into_bytes()
}

fn validate_provider(provider_id: &str) -> Result<(), VaultError> {
    let valid = !provider_id.is_empty() && provider_id.len() <= 64
        && provider_id.as_bytes()[0].is_ascii_alphanumeric()
        && provider_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte));
    if valid { Ok(()) } else { Err(VaultError::InvalidProvider) }
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct MemoryKeys(Arc<Mutex<std::collections::HashMap<String, [u8; 32]>>>);

    impl VaultKeyProvider for MemoryKeys {
        fn get_key(&self, provider_id: &str) -> Result<[u8; 32], VaultError> {
            self.0.lock().unwrap().get(provider_id).copied().ok_or(VaultError::KeyMissing)
        }
        fn get_or_create_key(&self, provider_id: &str) -> Result<[u8; 32], VaultError> {
            let mut keys = self.0.lock().unwrap();
            if let Some(key) = keys.get(provider_id) { return Ok(*key); }
            let mut key = [0_u8; 32];
            getrandom::getrandom(&mut key).map_err(|_| VaultError::Cryptography)?;
            keys.insert(provider_id.into(), key);
            Ok(key)
        }
        fn delete_key(&self, provider_id: &str) -> Result<(), VaultError> {
            self.0.lock().unwrap().remove(provider_id);
            Ok(())
        }
    }

    #[test]
    fn encrypted_vault_round_trips_and_binds_provider_identity() {
        let directory = tempfile::tempdir().unwrap();
        let store = ProviderVaultStore::new(directory.path(), MemoryKeys::default()).unwrap();
        let payload = br#"{"providerId":"openai","credential":"fixture-only"}"#;
        store.write("openai", payload).unwrap();
        assert_eq!(store.read("openai").unwrap(), payload);
        let on_disk = fs::read(store.path("openai")).unwrap();
        assert!(!String::from_utf8_lossy(&on_disk).contains("fixture-only"));
        assert!(matches!(store.read("gemini"), Err(VaultError::Missing)));
    }

    #[test]
    fn tampering_fails_closed_without_deleting_the_file() {
        let directory = tempfile::tempdir().unwrap();
        let store = ProviderVaultStore::new(directory.path(), MemoryKeys::default()).unwrap();
        store.write("openai", b"secret").unwrap();
        fs::write(store.path("openai"), b"tampered").unwrap();
        assert!(matches!(store.read("openai"), Err(VaultError::Corrupt)));
        assert!(store.path("openai").exists());
    }

    #[test]
    fn write_refuses_to_replace_existing_ciphertext_when_the_os_key_is_missing() {
        let directory = tempfile::tempdir().unwrap();
        let keys = MemoryKeys::default();
        let store = ProviderVaultStore::new(directory.path(), keys.clone()).unwrap();
        store.write("openai", b"original").unwrap();
        let before = fs::read(store.path("openai")).unwrap();
        keys.delete_key("openai").unwrap();
        assert!(matches!(store.write("openai", b"replacement"), Err(VaultError::KeyMissing)));
        assert_eq!(fs::read(store.path("openai")).unwrap(), before);
    }

    #[test]
    fn provider_ids_cannot_escape_the_vault_directory() {
        assert!(matches!(validate_provider("../escape"), Err(VaultError::InvalidProvider)));
        assert!(matches!(validate_provider(""), Err(VaultError::InvalidProvider)));
        assert!(validate_provider("provider.openai-1").is_ok());
    }

    #[test]
    fn remove_deletes_both_ciphertext_and_os_key() {
        let directory = tempfile::tempdir().unwrap();
        let keys = MemoryKeys::default();
        let store = ProviderVaultStore::new(directory.path(), keys.clone()).unwrap();
        store.write("openai", b"secret").unwrap();
        store.remove("openai").unwrap();
        assert!(!store.path("openai").exists());
        assert!(matches!(keys.get_key("openai"), Err(VaultError::KeyMissing)));
    }
}
