import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { requireUserId } from "@/lib/auth/verify.server";
import { SessionResolutionError } from "@/lib/auth/session-resolution";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { disconnectNotion } from "@/lib/mind/connectors/notion-oauth";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/oauth/notion/disconnect")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const originCheck = assertSameOrigin(request);
          if (!originCheck.ok) return json({ ok: false, error: originCheck.error }, 403);
          const userId = await requireUserId(readBearerToken(request));
          const status = await disconnectNotion({ ownerId: userId, expectedConnectedAt: request.headers.get("x-connected-at") ?? undefined });
          return json({
            ok: true,
            state: status.state,
            detail: status.detail,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unauthorized";
          const status = message === "Unauthorized" ? 401 : error instanceof SessionResolutionError ? error.status : 403;
          return json({ ok: false, error: message === "Unauthorized" ? "Sign in is required." : message }, status);
        }
      },
    },
  },
});
