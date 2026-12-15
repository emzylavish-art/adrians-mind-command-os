import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { requireUserId } from "@/lib/auth/verify.server";
import { oauthStatusFailure } from "@/lib/mind/connectors/status-http";
import { notionConnectionStatusPersistent } from "@/lib/mind/connectors/notion-oauth";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/oauth/notion/status")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const userId = await requireUserId(readBearerToken(request));
          const status = await notionConnectionStatusPersistent(userId);
          return json({
            ok: true,
            state: status.state,
            detail: status.detail,
            workspaceName: status.workspaceName,
            accountLabel: status.accountLabel,
            connectedAt: status.connectedAt,
          });
        } catch (error) {
          const failure = oauthStatusFailure(error);
          return json(failure.body, failure.status);
        }
      },
    },
  },
});
