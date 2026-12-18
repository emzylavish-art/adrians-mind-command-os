import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SERVICE_BOARD_HINT,
  type CloudConnectionPublic,
  type CloudConnectionRecord,
  type CloudSource,
  type CloudListResult,
} from "./types.ts";
import { getDurableAccessToken, hasDurableOAuthStore, readDurableConnection } from "../../connectors/durable-oauth.server.ts";
import { localDataPath } from "../../../local-data.ts";
import { resolveOAuthAccessToken } from "../../connectors/token-refresh.ts";
import { decryptSecret } from "../../connectors/crypto.ts";

let directory = localDataPath("mind-connectors");

export function setCloudConnectorDirectory(next: string) {
  directory = next;
}

export function cloudConnectorDirectory() {
  return directory;
}

function ownerDir(ownerId: string) {
  return join(directory, createHash("sha256").update(ownerId).digest("hex"));
}

export function cloudRecordPath(ownerId: string, source: CloudSource) {
  return join(ownerDir(ownerId), `${source}.json`);
}

export function readCloudConnectionRecord(ownerId: string, source: CloudSource): CloudConnectionRecord | null {
  const path = cloudRecordPath(ownerId, source);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as CloudConnectionRecord;
    if (parsed.ownerId !== ownerId || parsed.connector !== source) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function hasCloudConnectionRecord(ownerId: string, source: CloudSource): boolean {
  return readCloudConnectionRecord(ownerId, source) != null;
}

/**
 * Resolve a bearer token for Drive/OneDrive API calls.
 * Order: injected override → plaintext test field → MCP connectors getAccessToken (if present).
 * Never returns encrypted blobs to callers.
 */
export async function resolveCloudAccessToken(
  ownerId: string,
  source: CloudSource,
  _env: Record<string, string | undefined> = process.env,
): Promise<{ ok: true; token: string } | { ok: false; error: string }> {
  if (source === "onedrive") {
    return {
      ok: false,
      error: `OneDrive is not available in this app. Nothing was listed. ${SERVICE_BOARD_HINT}`,
    };
  }
  if (hasDurableOAuthStore()) {
    const resolved = await resolveOAuthAccessToken({ ownerId, connector: "google_drive" });
    if (resolved.ok) return { ok: true, token: resolved.token };
    return { ok: false, error: resolved.error };
  }
  const record = readCloudConnectionRecord(ownerId, source);
  if (!record) {
    return { ok: false, error: `Google Drive is not connected. ${SERVICE_BOARD_HINT}` };
  }
  if (typeof record.accessToken === "string" && record.accessToken.trim()) {
    return { ok: true, token: record.accessToken.trim() };
  }

  // OAuth connections save the grant encrypted with CONNECTOR_TOKEN_SECRET.
  // Prefer the renewal path (it honours expiry and the circuit breaker); fall
  // back to decrypting the saved grant, then to an honest secret-free reason.
  if (record.accessTokenEnc) {
    const resolved = await resolveOAuthAccessToken({ ownerId, connector: "google_drive" });
    if (resolved.ok) return { ok: true, token: resolved.token };
    const decrypted = decryptSecret(record.accessTokenEnc);
    if (decrypted && decrypted.trim()) return { ok: true, token: decrypted.trim() };
    return {
      ok: false,
      error:
        "A Google Drive connection record exists, but its encrypted token cannot be read. Set CONNECTOR_TOKEN_SECRET to the value used when the connection was saved, or reconnect Google Drive.",
    };
  }
  return {
    ok: false,
    error: `Google Drive connection record is incomplete (no usable token). ${SERVICE_BOARD_HINT}`,
  };
}

export function cloudConnectionStatus(
  ownerId: string,
  source: CloudSource,
  _env: Record<string, string | undefined> = process.env,
): CloudConnectionPublic {
  if (source === "onedrive") {
    return {
      source,
      state: "unsupported",
      detail: `OneDrive is not available in this app. Nothing was listed. ${SERVICE_BOARD_HINT}`,
    };
  }
  const record = readCloudConnectionRecord(ownerId, source);
  if (!record) {
    return {
      source,
      state: "not_connected",
      detail: `Google Drive is not connected. ${SERVICE_BOARD_HINT}`,
    };
  }
  return {
    source,
    state: "connected",
    detail: `Google Drive connection record found${record.accountLabel ? ` (${record.accountLabel})` : ""}. Tokens stay on the server.`,
    accountLabel: record.accountLabel,
    connectedAt: record.connectedAt,
  };
}

/** Serverless-safe status based on encrypted Postgres OAuth records. */
export async function cloudConnectionStatusPersistent(
  ownerId: string,
  source: CloudSource,
  env: Record<string, string | undefined> = process.env,
): Promise<CloudConnectionPublic> {
  const local = cloudConnectionStatus(ownerId, source, env);
  if (source !== "google_drive" || local.state === "connected" || !hasDurableOAuthStore()) return local;
  const row = await readDurableConnection(ownerId, "google_drive");
  if (!row || !(await getDurableAccessToken(ownerId, "google_drive"))) return local;
  return {
    source, state: "connected", detail: "Google Drive OAuth connection is stored securely on the server.",
    accountLabel: row.accountLabel, connectedAt: row.connectedAt,
  };
}

export async function allCloudConnectionStatusesPersistent(
  ownerId: string,
  env: Record<string, string | undefined> = process.env,
): Promise<CloudConnectionPublic[]> {
  return Promise.all((["google_drive", "onedrive"] as CloudSource[]).map((source) =>
    cloudConnectionStatusPersistent(ownerId, source, env)));
}

export function allCloudConnectionStatuses(
  ownerId: string,
  env: Record<string, string | undefined> = process.env,
): CloudConnectionPublic[] {
  return (["google_drive", "onedrive"] as CloudSource[]).map((source) => cloudConnectionStatus(ownerId, source, env));
}

/** A stored token is not a working connection. Google has to accept a file list. */
export function verifiedDriveStatus(stored: CloudConnectionPublic, listed: CloudListResult): CloudConnectionPublic {
  if (stored.source !== "google_drive" || stored.state !== "connected") return stored;
  if (listed.ok) return { ...stored, detail: "Google Drive accepted the stored token." };
  return { ...stored, state: "not_connected", detail: listed.error };
}
