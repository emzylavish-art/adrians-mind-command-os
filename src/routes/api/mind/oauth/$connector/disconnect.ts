import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { requireUserId } from "@/lib/auth/verify.server";
import { SessionResolutionError } from "@/lib/auth/session-resolution";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { disconnectConnector, isDynamicOauthConnector } from "@/lib/mind/connectors/connector-oauth";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/oauth/$connector/disconnect")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const connector = params.connector;
        if (!isDynamicOauthConnector(connector)) {
          return json({ ok: false, error: `Unknown OAuth connector: ${connector}` }, 404);
        }
        try {
          const originCheck = assertSameOrigin(request);
          if (!originCheck.ok) return json({ ok: false, error: originCheck.error }, 403);
          const userId = await requireUserId(readBearerToken(request));
          const status = await disconnectConnector(connector, { ownerId: userId, expectedConnectedAt: request.headers.get("x-connected-at") ?? undefined, accountId: request.headers.get("x-account-id") ?? undefined });
          return json({ ok: true, ...status });
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unauthorized";
          const status = message === "Unauthorized" ? 401 : error instanceof SessionResolutionError ? error.status : 403;
          return json({ ok: false, error: message === "Unauthorized" ? "Sign in is required." : message }, status);
        }
      },
    },
  },
});
