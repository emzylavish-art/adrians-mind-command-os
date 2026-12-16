use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine as _};
use provider_brain_vault::{OsKeyringKeyProvider, ProviderVaultStore, VaultError};
use serde::{Deserialize, Serialize};
use std::{io::{self, Read}, path::PathBuf};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    operation: String,
    provider_id: String,
    plaintext_base64: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Response {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    plaintext_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn vault_root() -> Result<PathBuf, String> {
    let base = dirs::data_local_dir().ok_or_else(|| "No secure per-user application data directory is available.".to_string())?;
    Ok(base.join("AdriansMindOS").join("provider-vault"))
}

fn execute(request: Request) -> Result<Option<String>, String> {
    let root = vault_root()?;
    let store = ProviderVaultStore::new(root, OsKeyringKeyProvider).map_err(|_| "Native credential store or vault directory is unavailable.".to_string())?;
    match request.operation.as_str() {
        "write" => {
            let encoded = request.plaintext_base64.ok_or_else(|| "Vault payload is missing.".to_string())?;
            if encoded.len() > 14_000_000 { return Err("Vault payload exceeds the size limit.".into()); }
            let bytes = STANDARD_NO_PAD.decode(encoded).map_err(|_| "Vault payload encoding is invalid.".to_string())?;
            store.write(&request.provider_id, &bytes).map_err(|_| "Secure vault write failed.".to_string())?;
            Ok(None)
        }
        "read" => {
            match store.read(&request.provider_id) {
                Ok(bytes) => Ok(Some(STANDARD_NO_PAD.encode(bytes))),
                Err(VaultError::Missing) => Err("Provider vault does not exist.".into()),
                Err(VaultError::KeyMissing) => Err("Provider vault key is missing; encrypted data was preserved.".into()),
                Err(_) => Err("Secure vault read failed.".into()),
            }
        }
        "remove" => {
            store.remove(&request.provider_id).map_err(|_| "Secure vault removal failed.".to_string())?;
            Ok(None)
        }
        _ => Err("Unsupported native vault operation.".into()),
    }
}

fn main() {
    let mut input = String::new();
    let response = match io::stdin().take(14_100_000).read_to_string(&mut input) {
        Ok(_) => match serde_json::from_str::<Request>(&input) {
            Ok(request) => match execute(request) {
                Ok(payload) => Response { ok: true, plaintext_base64: payload, error: None },
                Err(error) => Response { ok: false, plaintext_base64: None, error: Some(error) },
            },
            Err(_) => Response { ok: false, plaintext_base64: None, error: Some("Invalid native vault request.".into()) },
        },
        Err(_) => Response { ok: false, plaintext_base64: None, error: Some("Native vault input could not be read.".into()) },
    };
    if let Ok(output) = serde_json::to_string(&response) { println!("{output}"); }
}
