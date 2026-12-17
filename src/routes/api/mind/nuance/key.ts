import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { allowSharedMindRequest as allowMindRequest } from "@/lib/mind/rate-limit.server";
import { saveOwnerNuanceKey } from "@/lib/mind/nuance-live.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

export const Route = createFileRoute("/api/mind/nuance/key")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
        let user: string;
        try {
          user = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return reply({ ok: false, error: status === 401 ? "Sign in is required." : "Nuance key settings could not verify your session." }, status);
        }
        if (!await allowMindRequest("nuance_key", user, 5)) {
          return reply({ ok: false, error: "Too many key changes. Please wait." }, 429);
        }
        const parsed = await readJsonObjectBody(request, 2_000);
        if (!parsed.ok) return reply({ ok: false, error: parsed.status === 413 ? parsed.error : "The key was not understood. Nothing was saved." }, parsed.status);
        const key = typeof parsed.body.key === "string" ? parsed.body.key.trim() : "";
        const saved = await saveOwnerNuanceKey(user, key);
        if (!saved.ok) return reply({ ok: false, error: saved.error }, 400);
        return reply({ ok: true, configured: true });
      },
    },
  },
});
