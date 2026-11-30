import { createFileRoute } from "@tanstack/react-router";
import { requireUserId } from "@/lib/auth/verify.server";
import { applyDriveListResult, oauthStatusFailure } from "@/lib/mind/connectors/status-http";
import { connectorConnectionStatusPersistent, isDynamicOauthConnector } from "@/lib/mind/connectors/connector-oauth";
import { resolveCloudAccessToken } from "@/lib/mind/media/cloud/connection";
import { listGoogleDriveFiles } from "@/lib/mind/media/cloud/drive";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export const Route = createFileRoute("/api/mind/oauth/$connector/status")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const connector = params.connector;
        if (!isDynamicOauthConnector(connector)) {
          return json({ ok: false, error: `Unknown OAuth connector: ${connector}` }, 404);
        }
        try {
          const authorization = request.headers.get("authorization");
          const bearer = authorization?.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : undefined;
          const userId = await requireUserId(bearer);
          const status = await connectorConnectionStatusPersistent(connector, userId);
          if (connector === "google_drive" && status.state === "connected") {
            const token = await resolveCloudAccessToken(userId, "google_drive");
            if (!token.ok) return json({ ok: true, ...applyDriveListResult(status, { ok: false, error: token.error }) });
            return json({ ok: true, ...applyDriveListResult(status, await listGoogleDriveFiles({ token: token.token, pageSize: 1 })) });
          }
          return json({ ok: true, ...status });
        } catch (error) {
          const failure = oauthStatusFailure(error);
          return json(failure.body, failure.status);
        }
      },
    },
  },
});
