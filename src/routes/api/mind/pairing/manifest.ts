import { createHash } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { buildSignedAgentManifest } from "@/lib/mind/pairing/manifest.server";
import { verifyAgentFiles, type AgentManifest } from "@/lib/mind/pairing/integrity.ts";
import { readJsonObjectBody } from "@/lib/mind/request-body";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { allowSharedMindRequest } from "@/lib/mind/rate-limit.server";
import { PHONE_PLATFORM_CAPABILITIES, RELEASE_VERSION_CONTRACTS } from "@/lib/mind/phone-control-contract";

function requestClientKey(request: Request): string {
  const raw = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  return createHash("sha256").update(raw).digest("hex").slice(0, 24);
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

export const Route = createFileRoute("/api/mind/pairing/manifest")({
  server: {
    handlers: {
      GET: () => {
        const signed = buildSignedAgentManifest();
        if (!signed.ok) return json(signed, 503);
        return json({
          ok: true,
          manifest: signed.manifest,
          contracts: RELEASE_VERSION_CONTRACTS,
          phoneControl: {
            safetyTiers: 3,
            directTouchInjection: false,
            platforms: PHONE_PLATFORM_CAPABILITIES,
          },
        });
      },
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return json({ ok: false, error: origin.error }, 403);
        const url = new URL(request.url);
        if (url.searchParams.get("op") !== "verify") {
          return json({ ok: false, error: "Use op=verify." }, 400);
        }
        if (!await allowSharedMindRequest("pairing_manifest_verify", requestClientKey(request), 30, 60_000)) {
          return json({ ok: false, error: "Too many manifest verification requests. Try again shortly." }, 429);
        }
        const parsed = await readJsonObjectBody(request, 262_144);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        const manifest = parsed.body.manifest;
        const localFiles = parsed.body.localFiles;
        if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) || !localFiles || typeof localFiles !== "object" || Array.isArray(localFiles)) {
          return json({ ok: false, error: "manifest and localFiles objects required." }, 400);
        }
        const result = verifyAgentFiles(localFiles as Record<string, string>, manifest as AgentManifest, { requireSignature: true });
        if (!result.ok) return json(result, 400);
        return json({ ok: true });
      },
    },
  },
});
