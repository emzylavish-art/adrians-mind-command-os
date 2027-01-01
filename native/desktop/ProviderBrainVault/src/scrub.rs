use std::{
    fs,
    ops::{Deref, DerefMut},
    path::Path,
    sync::atomic::{compiler_fence, Ordering},
};

/// Best-effort volatile byte scrubbing so compiler optimizations cannot elide clearing secrets.
pub fn volatile_zero(bytes: &mut [u8]) {
    for byte in bytes.iter_mut() {
        // SAFETY: `byte` is a valid, aligned, uniquely borrowed mutable reference.
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
    compiler_fence(Ordering::SeqCst);
}

/// 256-bit key wrapper that scrubs key material in memory on drop.
pub struct ZeroizingKey([u8; 32]);

impl ZeroizingKey {
    pub fn new(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

impl Deref for ZeroizingKey {
    type Target = [u8; 32];
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl Drop for ZeroizingKey {
    fn drop(&mut self) {
        volatile_zero(&mut self.0);
    }
}

/// Variable-length secret buffer wrapper that scrubs owned bytes in memory on drop.
pub struct ZeroizingBytes(Vec<u8>);

impl ZeroizingBytes {
    pub fn new(bytes: Vec<u8>) -> Self {
        Self(bytes)
    }

    pub fn as_slice(&self) -> &[u8] {
        &self.0
    }
}

impl Deref for ZeroizingBytes {
    type Target = Vec<u8>;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl DerefMut for ZeroizingBytes {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}

impl Drop for ZeroizingBytes {
    fn drop(&mut self) {
        volatile_zero(&mut self.0);
    }
}

#[cfg(unix)]
pub fn restrict_dir_0700(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
}

#[cfg(not(unix))]
pub fn restrict_dir_0700(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

#[cfg(unix)]
pub fn restrict_file_0600(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
}

#[cfg(not(unix))]
pub fn restrict_file_0600(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zeroize_scrubs_key_and_plaintext_buffers() {
        let mut raw_key = [0xA5_u8; 32];
        volatile_zero(&mut raw_key);
        assert!(raw_key.iter().all(|b| *b == 0));

        let mut key = ZeroizingKey::new([0x5A_u8; 32]);
        assert_eq!(key.as_bytes()[0], 0x5A);
        volatile_zero(&mut key.0);
        assert!(key.as_bytes().iter().all(|b| *b == 0));

        let mut buf = ZeroizingBytes::new(b"secret-plaintext-token".to_vec());
        assert_eq!(buf.as_slice(), b"secret-plaintext-token");
        volatile_zero(&mut buf.0);
        assert!(buf.as_slice().iter().all(|b| *b == 0));
    }

    #[cfg(unix)]
    #[test]
    fn unix_vault_files_are_owner_only_0600() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("amcos-scrub-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        restrict_dir_0700(&dir).unwrap();
        assert_eq!(fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);

        let file = dir.join("openai.vault.enc");
        fs::write(&file, b"ciphertext").unwrap();
        restrict_file_0600(&file).unwrap();
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);

        let _ = fs::remove_dir_all(&dir);
    }
}
