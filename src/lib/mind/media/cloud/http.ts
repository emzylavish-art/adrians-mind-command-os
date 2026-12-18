import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus, SessionResolutionError } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { decideRequestIsolation } from "@/lib/mind/request-guard";
import { readJsonObjectBody } from "@/lib/mind/request-body";
import {
  allCloudConnectionStatusesPersistent,
  cloudConnectionStatusPersistent,
  resolveCloudAccessToken,
  verifiedDriveStatus,
} from "./connection.ts";
import { fetchGoogleDriveFile, listGoogleDriveFiles } from "./drive.ts";
import { fetchOneDriveFile, listOneDriveFiles } from "./onedrive.ts";
import { packageCloudFetchForComposer } from "./attach.ts";
import type { CloudSource } from "./types.ts";
import { isSafeCloudFileId, sanitizeMediaLabel } from "../harden.ts";
import { sharedIntegrationCircuits } from "../../integration-resilience.ts";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

async function userIdFrom(request: Request): Promise<string> {
  return requireUserId(readBearerToken(request));
}

function guardSite(request: Request): Response | null {
  if (decideRequestIsolation(request) === "block") {
    return json({ ok: false, error: "Forbidden: cross-site request blocked" }, 403);
  }
  return null;
}

function parseSource(value: unknown): CloudSource | null {
  return value === "google_drive" || value === "onedrive" ? value : null;
}

export async function handleCloudStatus(request: Request): Promise<Response> {
  const blocked = guardSite(request);
  if (blocked) return blocked;
  try {
    const userId = await userIdFrom(request);
    const sources = await allCloudConnectionStatusesPersistent(userId);
    const verified = [];
    for (const source of sources) {
      if (source.source !== "google_drive" || source.state !== "connected") {
        verified.push(source);
        continue;
      }
      const token = await resolveCloudAccessToken(userId, "google_drive");
      if (!token.ok) {
        verified.push({ ...source, state: "not_connected" as const, detail: token.error });
        continue;
      }
      verified.push(verifiedDriveStatus(source, await listGoogleDriveFiles({
        token: token.token,
        pageSize: 1,
        circuits: sharedIntegrationCircuits,
        circuitKey: "owner:" + userId + ":cloud:google_drive",
      })));
    }
    return json({ ok: true, sources: verified });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unauthorized";
    const status = message === "Unauthorized" ? 401 : error instanceof SessionResolutionError ? error.status : 403;
    return json({ ok: false, error: message === "Unauthorized" ? "Sign in is required." : message }, status);
  }
}

export async function handleCloudList(request: Request): Promise<Response> {
  const blocked = guardSite(request);
  if (blocked) return blocked;
  let userId: string;
  try {
    userId = await userIdFrom(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unauthorized";
    const status = message === "Unauthorized" ? 401 : error instanceof SessionResolutionError ? error.status : 403;
    return json({ ok: false, error: message === "Unauthorized" ? "Sign in is required." : message }, status);
  }
  const url = new URL(request.url);
  const source = parseSource(url.searchParams.get("source") ?? "google_drive");
  if (!source) return json({ ok: false, error: "Unknown cloud source." }, 400);
  const status = await cloudConnectionStatusPersistent(userId, source);
  if (status.state !== "connected") {
    return json({ ok: false, error: status.detail, state: status.state, source });
  }
  if (source === "onedrive") {
    const listed = listOneDriveFiles({});
    return json({ ...listed, source, state: status.state });
  }
  const token = await resolveCloudAccessToken(userId, source);
  if (!token.ok) return json({ ok: false, error: token.error, state: status.state, source });
  const listed = await listGoogleDriveFiles({
    token: token.token,
    pageToken: url.searchParams.get("pageToken") || undefined,
    query: url.searchParams.get("q") || undefined,
    circuits: sharedIntegrationCircuits,
    circuitKey: "owner:" + userId + ":cloud:" + source,
  });
  const verified = verifiedDriveStatus(status, listed);
  return json({ ...listed, source, state: verified.state, detail: verified.detail });
}

export async function handleCloudFetch(request: Request): Promise<Response> {
  const blocked = guardSite(request);
  if (blocked) return blocked;
  if (request.method !== "POST") return json({ ok: false, error: "Method not allowed." }, 405);
  let userId: string;
  try {
    userId = await userIdFrom(request);
  } catch (error) {
    const status = sessionErrorStatus(error);
    return json({ ok: false, error: status === 401 ? "Sign in is required." : "Session verification is unavailable." }, status);
  }
  const parsed = await readJsonObjectBody(request, 16_384);
  if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
  const body = parsed.body;
  const source = parseSource(body.source ?? "google_drive");
  if (!source) return json({ ok: false, error: "Unknown cloud source." }, 400);
  const fileId = typeof body.fileId === "string" ? body.fileId.trim() : "";
  const name = sanitizeMediaLabel(body.name, 180) || "drive-file";
  const mimeType = typeof body.mimeType === "string" ? body.mimeType : "application/octet-stream";
  if (!fileId) return json({ ok: false, error: "Pick a file first." }, 400);
  if (!isSafeCloudFileId(fileId)) return json({ ok: false, error: "That file id is not allowed." }, 400);

  const status = await cloudConnectionStatusPersistent(userId, source);
  if (status.state !== "connected") {
    return json({ ok: false, error: status.detail, state: status.state, source });
  }
  if (source === "onedrive") {
    return json(fetchOneDriveFile({ fileId, name }));
  }
  const token = await resolveCloudAccessToken(userId, source);
  if (!token.ok) return json({ ok: false, error: token.error, state: status.state, source });
  const fetched = await fetchGoogleDriveFile({
    token: token.token,
    fileId,
    name,
    mimeType,
    circuits: sharedIntegrationCircuits,
    circuitKey: "owner:" + userId + ":cloud:" + source,
  });
  if (!fetched.ok) return json(fetched);
  const packaged = packageCloudFetchForComposer(fetched);
  if (!packaged.ok) return json(packaged);
  if (packaged.kind === "image") {
    return json({
      ok: true,
      kind: "image",
      name: packaged.image.name,
      mime: packaged.image.mime,
      dataUrl: packaged.image.dataUrl,
      bytes: fetched.bytes,
      source,
    });
  }
  return json({
    ok: true,
    kind: "text",
    name: packaged.staged.name,
    text: packaged.staged.text,
    bytes: fetched.bytes,
    source,
  });
}
