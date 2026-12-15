import { createFileRoute } from "@tanstack/react-router";
import { buildSignedAgentManifest } from "@/lib/mind/pairing/manifest.server";
import { verifyAgentFiles, type AgentManifest } from "@/lib/mind/pairing/integrity.ts";
import { readJsonObjectBody } from "@/lib/mind/request-body";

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
        return json({ ok: true, manifest: signed.manifest });
      },
      POST: async ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get("op") !== "verify") {
          return json({ ok: false, error: "Use op=verify." }, 400);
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
