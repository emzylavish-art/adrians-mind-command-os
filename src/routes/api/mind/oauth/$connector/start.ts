import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { requireUserId } from "@/lib/auth/verify.server";
import { SessionResolutionError } from "@/lib/auth/session-resolution";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { buildConnectorAuthorizeUrlPersistent, isDynamicOauthConnector } from "@/lib/mind/connectors/connector-oauth";
import { getProvider } from "@/lib/mind/connectors/providers";
import { registerHyperbrowserOAuthClient, savedHyperbrowserOAuthClientId } from "@/lib/mind/connectors/hyperbrowser-mcp";
import { resolveDatabaseUrl } from "@/lib/env.server";
import { connectorTokenSecretStatus } from "@/lib/mind/connectors/crypto";
import { getSql } from "@/lib/db";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/oauth/$connector/start")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const connector = params.connector;
        if (!isDynamicOauthConnector(connector)) {
          return json({ ok: false, error: `Unknown OAuth connector: ${connector}` }, 404);
        }
        try {
          const originCheck = assertSameOrigin(request);
          if (!originCheck.ok) return json({ ok: false, error: originCheck.error }, 403);
          const userId = await requireUserId(readBearerToken(request));
          const wantsJson =
            request.headers.get("accept")?.includes("application/json") ||
            new URL(request.url).searchParams.get("format") === "json";
          let started;
          if (connector === "hyperbrowser") {
            const {
              hyperbrowserConnectionPrerequisiteProblem,
              hyperbrowserOAuthSchemaReady,
            } = await import("@/lib/mind/connectors/hyperbrowser-mcp");
            const serverless = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
            const prerequisite = hyperbrowserConnectionPrerequisiteProblem({
              serverless,
              durableDatabase: Boolean(resolveDatabaseUrl()),
              encryptedTokenStore: connectorTokenSecretStatus().ok,
            });
            if (prerequisite) return json({ ok: false, error: prerequisite, state: "not_configured" }, 503);
            if (serverless) {
              const sql = await getSql();
              const columns = await sql.query<{ table_name: string; column_name: string }>(
                "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema() AND ((table_name = 'mind_oauth_connections' AND column_name = 'oauth_client_id') OR (table_name = 'mind_oauth_pending' AND column_name = 'oauth_client_id'))"
              );
              if (!hyperbrowserOAuthSchemaReady(columns)) {
                return json({
                  ok: false,
                  state: "not_configured",
                  error: "Production database migration 0039 is not applied. Hyperbrowser sign-in is blocked until the verified release migration is completed.",
                }, 503);
              }
            }
            const env = getProvider("hyperbrowser").readEnv();
            const configuredClientId = env.clientId && env.clientId !== "hyperbrowser-dynamic-registration" ? env.clientId : null;
            const clientId = configuredClientId ?? await savedHyperbrowserOAuthClientId(userId) ??
              await registerHyperbrowserOAuthClient(env.redirectUri ?? "");
            started = await buildConnectorAuthorizeUrlPersistent(connector, {
              ownerId: userId,
              env: { ...env, clientId },
            });
          } else {
            started = await buildConnectorAuthorizeUrlPersistent(connector, { ownerId: userId });
          }
          if (!started.ok) return json({ ok: false, error: started.error, state: "not_configured" }, 400);
          if (wantsJson) return json({ ok: true, url: started.url, state: started.state, connector });
          return Response.redirect(started.url, 302);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unauthorized";
          const status = message === "Unauthorized" ? 401 : error instanceof SessionResolutionError ? error.status : 403;
          return json({ ok: false, error: message === "Unauthorized" ? "Sign in is required." : message }, status);
        }
      },
    },
  },
});
