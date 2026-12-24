/** Multi-account cloud storage rotation types (server-only). */

import { readCappedBody } from "../../mcp/http-body.ts";

export const STORAGE_SERVICES = ["google_drive", "dropbox", "onedrive"] as const;
export type StorageService = (typeof STORAGE_SERVICES)[number];

export type StorageAccountConfig = {
  service: StorageService;
  /** Placeholder or real account email — never a secret. */
  accountEmail: string;
  /** Soft quota ceiling in bytes (free-tier defaults: Drive 15GB, Dropbox 2GB, OneDrive 5GB). */
  capBytes: number;
  /** Lower order uploads first (1 = Drive default). */
  order: number;
  enabled: boolean;
};

export type StorageAccountsFile = {
  version: 1;
  /** Switch when used + fileSize > cap × threshold (default 0.9). */
  switchThreshold: number;
  accounts: StorageAccountConfig[];
};

export type StorageQuota = {
  usedBytes: number;
  totalBytes: number;
  source: "live" | "ledger" | "unknown";
};

export type StorageHealth =
  | { ok: true; connected: true; detail?: string }
  | { ok: true; connected: false; detail: string }
  | { ok: false; connected: false; detail: string };

export type StorageUploadInput = {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  /** Remote folder path segments under AdriansMind/, e.g. ["media", "imagine"]. */
  folderSegments?: string[];
};

export type StorageUploadResult = {
  remoteId: string;
  remotePath: string;
  bytes: number;
  service: StorageService;
  accountEmail: string;
};

export type StorageProvider = {
  readonly service: StorageService;
  upload(input: StorageUploadInput & { accessToken: string }): Promise<StorageUploadResult>;
  quota(accessToken: string): Promise<StorageQuota>;
  health(accessToken: string | null): Promise<StorageHealth>;
};

export type StoreMediaInput = {
  ownerId: string;
  bytes: Uint8Array;
  fileName: string;
  mimeType?: string;
  folderSegments?: string[];
};

export type StoreMediaSuccess = {
  ok: true;
  service: StorageService;
  accountEmail: string;
  remoteId: string;
  remotePath: string;
  bytes: number;
  usedBytes: number;
  capBytes: number;
  switchedFrom?: StorageService;
  /** Set when the provider accepted the upload but the local ledger/audit write failed. */
  bookkeepingWarning?: string;
};

export type StoreMediaFailure = {
  ok: false;
  error: string;
  code: "storage_full" | "not_connected" | "invalid_input" | "upload_failed" | "unauthorized";
};

export type StoreMediaResult = StoreMediaSuccess | StoreMediaFailure;

export type AccountPublicStatus = {
  service: StorageService;
  accountEmail: string;
  enabled: boolean;
  order: number;
  connected: boolean;
  detail: string;
  usedBytes: number;
  capBytes: number;
  remainingBytes: number;
  nearCap: boolean;
  quotaSource: StorageQuota["source"];
};

/** Default free-tier caps (bytes). */
export const DEFAULT_CAPS = {
  google_drive: 15 * 1024 * 1024 * 1024, // 15 GiB
  dropbox: 2 * 1024 * 1024 * 1024, // 2 GiB
  onedrive: 5 * 1024 * 1024 * 1024, // 5 GiB
} as const;

export const DEFAULT_SWITCH_THRESHOLD = 0.9;
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MiB per request (route cap)
export const MEDIA_REMOTE_ROOT = "AdriansMind";

/**
 * HTTP failure raised by a storage provider. Carries the parsed status and, for
 * 429 responses, the provider's Retry-After header so the rotation breaker can
 * honour an explicit server wait instead of the default cooldown.
 */
export class StorageHttpError extends Error {
  status: number;
  retryAfterHeader: string | null;
  constructor(message: string, status: number, retryAfterHeader: string | null = null) {
    super(message);
    this.name = "StorageHttpError";
    this.status = status;
    this.retryAfterHeader = status === 429 ? retryAfterHeader : null;
  }
}

/** Build a StorageHttpError from a non-ok fetch Response, capturing Retry-After on 429. */
export function storageHttpError(prefix: string, response: { status: number; headers?: { get(name: string): string | null } | null }): StorageHttpError {
  return new StorageHttpError(`${prefix} returned ${response.status}`, response.status, response.headers?.get?.("retry-after") ?? null);
}

/**
 * A 2xx reply the provider sent but whose body could not be used: unparseable JSON
 * or missing required metadata. That is the provider answering badly, not an outage,
 * so the rotation breaker must not hold a half-open trial lease on it.
 */
export class StorageMalformedReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageMalformedReplyError";
  }
}

/** Read JSON from a 2xx storage reply, classifying an unusable body as a malformed reply. */
export const MAX_STORAGE_JSON_BYTES = 128_000;

type StorageJsonResponse = {
  json(): Promise<unknown>;
  headers?: { get(name: string): string | null };
  body?: unknown;
  text?: () => Promise<string>;
};

export async function readStorageJson<T>(prefix: string, response: StorageJsonResponse, signal?: AbortSignal): Promise<T> {
  try {
    // Compatibility for synthetic test transports; production Fetch responses expose a stream.
    if (response.body === undefined) return (await response.json()) as T;
    const capped = await readCappedBody({
      headers: response.headers ?? { get: () => null },
      body: response.body,
      text: () => response.text ? response.text() : response.json().then(value => JSON.stringify(value)),
    }, MAX_STORAGE_JSON_BYTES, { signal });
    if (!capped.ok) throw new StorageMalformedReplyError(`${prefix} exceeded the response size limit.`);
    return JSON.parse(capped.text) as T;
  } catch (caught) {
    // A request deadline expiring while the body is read is transport failure;
    // only non-timeout unreadable 2xx bodies are malformed answered replies.
    if (caught instanceof Error && caught.name === "TimeoutError") throw caught;
    if (caught instanceof StorageMalformedReplyError) throw caught;
    throw new StorageMalformedReplyError(`${prefix} returned an unreadable reply.`);
  }
}
