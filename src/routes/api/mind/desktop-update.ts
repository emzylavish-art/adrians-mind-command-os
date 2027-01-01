import { createHash } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import {
  decideUpdate,
  publicManifest,
  publishedManifest,
  readCloudManifest,
  updateNote,
} from "@/lib/mind/desktop-update";
import { allowSharedMindRequest } from "@/lib/mind/rate-limit.server";
import { PHONE_PLATFORM_CAPABILITIES, RELEASE_VERSION_CONTRACTS } from "@/lib/mind/phone-control-contract";

const PACKAGE_CONTRACTS = {
  contracts: RELEASE_VERSION_CONTRACTS,
  packages: {
    mindOsFull: {
      repo: "emzylavish-art/adrians-mind-command-os",
      version: RELEASE_VERSION_CONTRACTS.mindOs,
      includesBuiltInNyx: true,
    },
    nyxStandalone: {
      version: RELEASE_VERSION_CONTRACTS.nyxGateway,
      protocolMajor: RELEASE_VERSION_CONTRACTS.protocolMajor,
      standalone: true,
    },
    phoneControlApp: {
      version: RELEASE_VERSION_CONTRACTS.phoneControlApp,
      protocolMajor: RELEASE_VERSION_CONTRACTS.protocolMajor,
      platforms: PHONE_PLATFORM_CAPABILITIES,
    },
  },
} as const;

const CLOUD_CACHE_TTL_MS = 5 * 60_000;
let cloudManifestCache: { value: unknown; expiresAt: number } | null = null;

function requestClientKey(request: Request): string {
  const raw = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  return createHash("sha256").update(raw).digest("hex").slice(0, 24);
}

async function readCachedCloudManifest(): Promise<unknown> {
  const now = Date.now();
  if (cloudManifestCache && cloudManifestCache.expiresAt > now) {
    return cloudManifestCache.value;
  }
  const value = await readCloudManifest();
  cloudManifestCache = { value, expiresAt: now + CLOUD_CACHE_TTL_MS };
  return value;
}

function json(body: unknown, status = 200, cacheControl = "no-store") {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": cacheControl,
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      "x-frame-options": "DENY",
    },
  });
}

export const Route = createFileRoute("/api/mind/desktop-update")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const local = publicManifest(publishedManifest);
        const check = new URL(request.url).searchParams.get("check");
        if (check !== "cloud") return json({ ...local, ...PACKAGE_CONTRACTS });
        if (!await allowSharedMindRequest("desktop_update_cloud", requestClientKey(request), 30, 60_000)) {
          return json({ ok: false, error: "Too many update checks. Try again shortly." }, 429);
        }
        const cloud = await readCachedCloudManifest();
        const decision = decideUpdate(local.build, cloud);
        return json({
          ...local,
          ...PACKAGE_CONTRACTS,
          cloud,
          decision,
          note: updateNote(local.build, cloud, decision),
        }, 200, "public, max-age=60, s-maxage=300");
      },
    },
  },
});
