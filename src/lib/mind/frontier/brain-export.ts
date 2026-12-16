import type { Workspace } from "../types.ts";

export type EncryptedBrainBackup = {
  format: "adrians-mind-encrypted-backup-v1";
  algorithm: "AES-GCM-256/PBKDF2-SHA256";
  iterations: 210000;
  createdAt: string;
  sha256: string;
  saltBase64: string;
  ivBase64: string;
  ciphertextBase64: string;
  stats: { projects: number; memories: number; chats: number; agents: number; schedules: number };
};

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, usage: KeyUsage[]): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 210_000, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    usage,
  );
}

/** Create an AES-GCM encrypted, SHA-256 verified full-brain backup (excludes temporary chats). */
export async function exportEncryptedBrainBackup(ws: Workspace, passphrase: string): Promise<EncryptedBrainBackup> {
  if (passphrase.trim().length < 8) throw new Error("Passphrase must be at least 8 characters.");
  const sanitized: Workspace = { ...ws, chats: ws.chats.filter((c) => !c.temporary) };
  const payload = new TextEncoder().encode(JSON.stringify(sanitized)) as Uint8Array<ArrayBuffer>;
  const sha256 = await sha256Hex(payload);
  const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const key = await deriveKey(passphrase, salt, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, payload));

  return {
    format: "adrians-mind-encrypted-backup-v1",
    algorithm: "AES-GCM-256/PBKDF2-SHA256",
    iterations: 210_000,
    createdAt: new Date().toISOString(),
    sha256,
    saltBase64: bytesToBase64(salt),
    ivBase64: bytesToBase64(iv),
    ciphertextBase64: bytesToBase64(cipher),
    stats: {
      projects: sanitized.projects.length,
      memories: sanitized.memories.length,
      chats: sanitized.chats.length,
      agents: sanitized.agents.length,
      schedules: sanitized.schedules.length,
    },
  };
}

/** Decrypt and SHA-256 verify an encrypted full-brain backup before any restore. */
export async function verifyAndDecryptBrainBackup(
  backup: EncryptedBrainBackup,
  passphrase: string,
): Promise<{ ok: true; workspace: Workspace } | { ok: false; error: string }> {
  try {
    if (backup.format !== "adrians-mind-encrypted-backup-v1") {
      return { ok: false, error: "Unsupported backup format." };
    }
    if (backup.algorithm !== "AES-GCM-256/PBKDF2-SHA256" || backup.iterations !== 210_000) {
      return { ok: false, error: "Unsupported backup cipher parameters." };
    }
    if (typeof passphrase !== "string" || passphrase.trim().length < 8) {
      return { ok: false, error: "Passphrase must be at least 8 characters." };
    }
    const salt = base64ToBytes(backup.saltBase64);
    const iv = base64ToBytes(backup.ivBase64);
    const cipher = base64ToBytes(backup.ciphertextBase64);
    const key = await deriveKey(passphrase, salt, ["decrypt"]);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher)) as Uint8Array<ArrayBuffer>;
    const digest = await sha256Hex(plain);
    if (digest !== backup.sha256) {
      return { ok: false, error: "Backup integrity checksum mismatch." };
    }
    const workspace = JSON.parse(new TextDecoder().decode(plain)) as Workspace;
    if (!workspace || !Array.isArray(workspace.projects) || !Array.isArray(workspace.memories)) {
      return { ok: false, error: "Decrypted payload is not a valid Workspace snapshot." };
    }
    return { ok: true, workspace };
  } catch {
    return { ok: false, error: "Incorrect passphrase or corrupted backup payload." };
  }
}
