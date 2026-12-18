import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { StorageService } from "./types.ts";
import { localDataPath } from "../../../local-data.ts";
import { decryptSecret } from "../../connectors/crypto.ts";

/**
 * Credential resolver for storage rotation.
 * Reads existing connection records (.data/mind-connectors/.../<service>.json)
 * or env vars. Does NOT implement OAuth — MCP Integration Bot owns that.
 */

type ConnectionRecord = {
  connector?: string;
  ownerId?: string;
  accessToken?: string;
  accessTokenEnc?: string;
  accountLabel?: string;
  connectedAt?: string;
};

let connectorDirectory = localDataPath("mind-connectors");

export function setStorageConnectorDirectory(next: string) {
  connectorDirectory = next;
}

export function storageConnectorDirectory() {
  return connectorDirectory;
}

const ENV_KEYS: Record<StorageService, string> = {
  google_drive: "MIND_GOOGLE_DRIVE_TOKEN",
  dropbox: "MIND_DROPBOX_TOKEN",
  onedrive: "MIND_ONEDRIVE_TOKEN",
};

/** Map storage service → on-disk connection record filename stem. */
function recordStem(service: StorageService): string {
  return service; // google_drive.json, dropbox.json, onedrive.json
}

function ownerDir(ownerId: string) {
  return join(connectorDirectory, createHash("sha256").update(ownerId).digest("hex"));
}

export function storageRecordPath(ownerId: string, service: StorageService) {
  return join(ownerDir(ownerId), `${recordStem(service)}.json`);
}

export function readStorageConnectionRecord(ownerId: string, service: StorageService): ConnectionRecord | null {
  const path = storageRecordPath(ownerId, service);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as ConnectionRecord;
    if (parsed.ownerId && parsed.ownerId !== ownerId) return null;
    if (parsed.connector && parsed.connector !== service) return null;
    return parsed;
  } catch {
    return null;
  }
}

export type ResolveTokenResult =
  | { ok: true; token: string; accountLabel?: string; source: "env" | "record" }
  | { ok: false; reason: "not_connected" | "encrypted_only" | "incomplete"; detail: string };

export function resolveStorageAccessToken(
  ownerId: string,
  service: StorageService,
  env: Record<string, string | undefined> = process.env,
): ResolveTokenResult {
  const envKey = ENV_KEYS[service];
  const fromEnv = env[envKey]?.trim();
  if (fromEnv) {
    return { ok: true, token: fromEnv, accountLabel: "env-token", source: "env" };
  }

  const record = readStorageConnectionRecord(ownerId, service);
  if (!record) {
    return {
      ok: false,
      reason: "not_connected",
      detail: `${service} is not connected. Connect it on ServiceBoard (MCP Integration owns OAuth), or set ${envKey}.`,
    };
  }
  if (typeof record.accessToken === "string" && record.accessToken.trim()) {
    return {
      ok: true,
      token: record.accessToken.trim(),
      accountLabel: record.accountLabel,
      source: "record",
    };
  }
  if (record.accessTokenEnc) {
    // OAuth connections save the token encrypted with CONNECTOR_TOKEN_SECRET.
    // Decrypt only for this call; the plaintext is never persisted or logged.
    const decrypted = decryptSecret(record.accessTokenEnc);
    if (decrypted && decrypted.trim()) {
      return {
        ok: true,
        token: decrypted.trim(),
        accountLabel: record.accountLabel,
        source: "record",
      };
    }
    return {
      ok: false,
      reason: "encrypted_only",
      detail: `${service} connection record exists but the encrypted token cannot be read. Set CONNECTOR_TOKEN_SECRET to the value used when the connection was saved, or reconnect ${service}.`,
    };
  }
  return {
    ok: false,
    reason: "incomplete",
    detail: `${service} connection record is incomplete (no usable token).`,
  };
}

/**
 * Async token resolution for the rotation/status paths. When the saved record
 * holds an encrypted OAuth grant, the connector refresh path is tried first so
 * an expired access token is renewed normally; any failure falls back to the
 * sync record/env resolution and never escalates.
 */
export async function resolveStorageToken(
  ownerId: string,
  service: StorageService,
  env: Record<string, string | undefined> = process.env,
): Promise<ResolveTokenResult> {
  const fromEnv = env[ENV_KEYS[service]]?.trim();
  if (fromEnv) return { ok: true, token: fromEnv, accountLabel: "env-token", source: "env" };
  const record = readStorageConnectionRecord(ownerId, service);
  if (record?.accessTokenEnc && service === "google_drive") {
    try {
      const { resolveOAuthAccessToken } = await import("../../connectors/token-refresh.ts");
      const refreshed = await resolveOAuthAccessToken({ ownerId, connector: "google_drive" });
      if (refreshed.ok && refreshed.token.trim()) {
        return { ok: true, token: refreshed.token.trim(), accountLabel: refreshed.grant.accountLabel, source: "record" };
      }
    } catch {
      /* fall through to the sync record/env resolution */
    }
  }
  return resolveStorageAccessToken(ownerId, service, env);
}

export function isStorageAccountConnected(
  ownerId: string,
  service: StorageService,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return resolveStorageAccessToken(ownerId, service, env).ok === true;
}
