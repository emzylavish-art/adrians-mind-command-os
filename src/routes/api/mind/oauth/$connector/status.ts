import { createFileRoute } from "@tanstack/react-router";
import { requireUserId } from "@/lib/auth/verify.server";
import { applyGithubIdentityResult, checkGithubIdentity } from "@/lib/mind/connectors/github-identity";
import { saveOAuthRecovery } from "@/lib/mind/connectors/recovery";
import { resolveOAuthAccessToken } from "@/lib/mind/connectors/token-refresh";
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
          if (connector === "github" && status.state === "connected") {
            const grant = await resolveOAuthAccessToken({ ownerId: userId, connector: "github" });
            if (!grant.ok) {
              if (!grant.reconnect) return json({ ok: true, ...status, detail: `${status.detail} ${grant.error}` });
              return json({ ok: true, ...applyGithubIdentityResult(status, { ok: false, refused: true, error: grant.error }) });
            }
            const checked = await checkGithubIdentity(grant.token);
            if (!checked.ok && checked.refused && grant.grant.connectedAt) {
              await saveOAuthRecovery(userId, "github", {
                connectionAt: grant.grant.connectedAt,
                status: "reconnect_required",
                detail: checked.error,
                at: new Date().toISOString(),
              }).catch(() => undefined);
            }
            return json({ ok: true, ...applyGithubIdentityResult(status, checked) });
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
