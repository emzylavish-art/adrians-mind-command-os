import type { CloudFetchResult, CloudFileItem, CloudListResult } from "./types.ts";
import type { CircuitRegistry } from "../../integration-resilience.ts";

type FetchLike = (url: string, init?: RequestInit) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  arrayBuffer: () => Promise<ArrayBuffer>;
  text: () => Promise<string>;
  headers: { get(name: string): string | null };
  body?: ReadableStream<Uint8Array> | null;
}>;

function isTimeoutFailure(error: unknown, signal: AbortSignal): boolean {
  return (error instanceof Error && error.name === "TimeoutError") ||
    (signal.aborted && signal.reason instanceof Error && signal.reason.name === "TimeoutError");
}

async function readDriveBytesCapped(res: Awaited<ReturnType<FetchLike>>, maxBytes: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    return null;
  }
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength > maxBytes ? null : buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";

/** Export targets for native Google editors: Docs → Markdown, Sheets → CSV, Slides → PDF. */
const DRIVE_EXPORT_MIME: Record<string, string> = {
  "application/vnd.google-apps.document": "text/markdown",
  "application/vnd.google-apps.spreadsheet": "text/csv",
  "application/vnd.google-apps.presentation": "application/pdf",
};

const DRIVE_EXPORT_SUFFIX: Record<string, string> = {
  "text/markdown": ".md",
  "text/csv": ".csv",
  "application/pdf": ".pdf",
};

export function isDriveImageMime(mime: string): boolean {
  return /^(image\/(png|jpeg|jpg|gif|webp))$/i.test(mime);
}

export function isDriveTextMime(mime: string, name: string): boolean {
  if (/^(text\/|application\/(json|csv|javascript|typescript))/i.test(mime)) return true;
  return /\.(txt|md|csv|json|js|ts|mjs)$/i.test(name);
}

export async function listGoogleDriveFiles(input: {
  token: string;
  pageToken?: string;
  pageSize?: number;
  query?: string;
  fetchImpl?: FetchLike;
  circuits?: CircuitRegistry;
  circuitKey?: string;
  signal?: AbortSignal;
}): Promise<CloudListResult> {
  const fetchImpl = input.fetchImpl ?? (globalThis.fetch as FetchLike);
  const circuit = input.circuits && input.circuitKey ? input.circuits : null;
  if (circuit && input.circuitKey) {
    const admitted = circuit.admit(input.circuitKey);
    if (!admitted.allowed) {
      return {
        ok: false,
        error: "Google Drive is paused after repeated upstream failures. Nothing was listed. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".",
      };
    }
  }
  const url = new URL(DRIVE_FILES);
  url.searchParams.set("pageSize", String(Math.min(50, Math.max(1, input.pageSize ?? 25))));
  url.searchParams.set("fields", "nextPageToken,files(id,name,mimeType,modifiedTime,size)");
  url.searchParams.set("q", input.query?.trim() || "trashed=false");
  if (input.pageToken) url.searchParams.set("pageToken", input.pageToken);
  const requestSignal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl(url.toString(), {
      redirect: "error",
      signal: requestSignal,
      headers: { authorization: `Bearer ${input.token}`, accept: "application/json" },
    });
  } catch {
    circuit?.failure(input.circuitKey ?? "", { status: null });
    return { ok: false, error: "Google Drive could not be reached. Nothing was listed." };
  }
  if (res.status === 401 || res.status === 403) {
    // Drive answered (auth refusal): release any half-open trial lease.
    circuit?.success(input.circuitKey ?? "");
    return { ok: false, error: "Google Drive refused the stored token. Nothing was listed.", state: "not_connected" };
  }
  if (!res.ok) {
    if (res.status === 429 || res.status >= 500 || res.status === 408) {
      circuit?.failure(input.circuitKey ?? "", { status: res.status, retryAfterHeader: res.status === 429 ? res.headers?.get("retry-after") ?? null : null });
    } else {
      circuit?.success(input.circuitKey ?? "");
    }
    return { ok: false, error: `Google Drive returned ${res.status}. Nothing was listed.` };
  }
  let body: {
    nextPageToken?: string;
    files?: { id?: string; name?: string; mimeType?: string; modifiedTime?: string; size?: string }[];
  };
  try {
    body = (await res.json()) as typeof body;
  } catch (caught) {
    if (isTimeoutFailure(caught, requestSignal)) circuit?.failure(input.circuitKey ?? "", { status: null });
    else circuit?.success(input.circuitKey ?? "");
    // Non-timeout body defects are answered shape failures, not outages.
    return { ok: false, error: "Google Drive returned an unreadable listing. Nothing was listed." };
  }
  circuit?.success(input.circuitKey ?? "");
  const files: CloudFileItem[] = [];
  for (const row of body.files ?? []) {
    if (!row.id || !row.name) continue;
    files.push({
      id: row.id,
      name: row.name,
      mimeType: row.mimeType || "application/octet-stream",
      modifiedTime: row.modifiedTime,
      size: row.size ? Number(row.size) : undefined,
      source: "google_drive",
    });
  }
  return { ok: true, files, nextPageToken: body.nextPageToken };
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export async function fetchGoogleDriveFile(input: {
  token: string;
  fileId: string;
  name: string;
  mimeType: string;
  fetchImpl?: FetchLike;
  maxBytes?: number;
  circuits?: CircuitRegistry;
  circuitKey?: string;
  signal?: AbortSignal;
}): Promise<CloudFetchResult> {
  const fetchImpl = input.fetchImpl ?? (globalThis.fetch as FetchLike);
  const circuit = input.circuits && input.circuitKey ? input.circuits : null;
  if (circuit && input.circuitKey) {
    const admitted = circuit.admit(input.circuitKey);
    if (!admitted.allowed) {
      return {
        ok: false,
        error: "Google Drive is paused after repeated upstream failures. Nothing was downloaded. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".",
      };
    }
  }
  const maxBytes = input.maxBytes ?? 1_800_000;
  const mime = input.mimeType || "application/octet-stream";

  // Native Google editors have no binary body; export to an attachable format.
  const exportMime = DRIVE_EXPORT_MIME[mime];
  if (mime.startsWith("application/vnd.google-apps.") && !exportMime) {
    // A local selection guard: no Drive request was sent, so release the trial lease.
    circuit?.success(input.circuitKey ?? "");
    return {
      ok: false,
      error: "That Google Drive item is a folder or an unsupported Google type. Attach a document, sheet, slide deck or binary file.",
    };
  }
  const url = exportMime
    ? `${DRIVE_FILES}/${encodeURIComponent(input.fileId)}/export?mimeType=${encodeURIComponent(exportMime)}`
    : `${DRIVE_FILES}/${encodeURIComponent(input.fileId)}?alt=media`;
  const effectiveMime = exportMime ?? mime;
  const effectiveName = exportMime ? input.name + DRIVE_EXPORT_SUFFIX[exportMime] : input.name;
  const requestSignal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl(url, { redirect: "error", signal: requestSignal, headers: { authorization: `Bearer ${input.token}` } });
  } catch {
    circuit?.failure(input.circuitKey ?? "", { status: null });
    return { ok: false, error: "Google Drive could not be reached. Nothing was downloaded." };
  }
  if (res.status === 401 || res.status === 403) {
    circuit?.success(input.circuitKey ?? "");
    return { ok: false, error: "Google Drive refused the stored token. Nothing was downloaded." };
  }
  if (!res.ok) {
    if (res.status === 429 || res.status >= 500 || res.status === 408) {
      circuit?.failure(input.circuitKey ?? "", { status: res.status, retryAfterHeader: res.status === 429 ? res.headers?.get("retry-after") ?? null : null });
    } else {
      circuit?.success(input.circuitKey ?? "");
    }
    return { ok: false, error: `Google Drive returned ${res.status}. Nothing was downloaded.` };
  }
  let buffer: Uint8Array | null;
  try {
    buffer = await readDriveBytesCapped(res, maxBytes);
  } catch (caught) {
    if (isTimeoutFailure(caught, requestSignal)) circuit?.failure(input.circuitKey ?? "", { status: null });
    else circuit?.success(input.circuitKey ?? "");
    // Non-timeout body defects are answered shape failures, not outages.
    return { ok: false, error: "Google Drive returned an unreadable file body. Nothing was downloaded." };
  }
  circuit?.success(input.circuitKey ?? "");
  if (!buffer) {
    return { ok: false, error: `That Drive file is too large to attach (limit ${maxBytes} bytes).` };
  }
  if (buffer.byteLength === 0) return { ok: false, error: "That Drive file was empty." };

  if (isDriveImageMime(effectiveMime) || /\.(png|jpe?g|gif|webp)$/i.test(effectiveName)) {
    return {
      ok: true,
      name: effectiveName,
      mimeType: isDriveImageMime(effectiveMime) ? effectiveMime : "image/jpeg",
      base64: bytesToBase64(buffer),
      bytes: buffer.byteLength,
      kind: "image",
    };
  }

  if (isDriveTextMime(effectiveMime, effectiveName)) {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
    if (text.includes("\u0000")) {
      return { ok: false, error: "That Drive file looks binary and is not a supported text or image attach." };
    }
    return {
      ok: true,
      name: effectiveName,
      mimeType: effectiveMime,
      base64: bytesToBase64(buffer),
      bytes: buffer.byteLength,
      kind: "text",
      text: text.slice(0, 40_000),
    };
  }

  return {
    ok: true,
    name: effectiveName,
    mimeType: effectiveMime,
    base64: bytesToBase64(buffer),
    bytes: buffer.byteLength,
    kind: "unsupported",
  };
}
