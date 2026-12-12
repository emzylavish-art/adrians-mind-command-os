import { createFileRoute } from "@tanstack/react-router";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { buildConnectorAuthorizeUrlPersistent, isDynamicOauthConnector } from "@/lib/mind/connectors/connector-oauth";
import { getProvider } from "@/lib/mind/connectors/providers";
import { registerHyperbrowserOAuthClient, savedHyperbrowserOAuthClientId } from "@/lib/mind/connectors/hyperbrowser-mcp";
import { resolveDatabaseUrl } from "@/lib/env.server";
import { connectorTokenSecretStatus } from "@/lib/mind/connectors/crypto";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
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
          const authorization = request.headers.get("authorization");
          const bearer = authorization?.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : undefined;
          const userId = await requireUserId(bearer);
          const wantsJson =
            request.headers.get("accept")?.includes("application/json") ||
            new URL(request.url).searchParams.get("format") === "json";
          let started;
          if (connector === "hyperbrowser") {
            const { hyperbrowserConnectionPrerequisiteProblem } = await import("@/lib/mind/connectors/hyperbrowser-mcp");
            const prerequisite = hyperbrowserConnectionPrerequisiteProblem({
              serverless: Boolean(process.env.VERCEL),
              durableDatabase: Boolean(resolveDatabaseUrl()),
              encryptedTokenStore: connectorTokenSecretStatus().ok,
            });
            if (prerequisite) return json({ ok: false, error: prerequisite, state: "not_configured" }, 503);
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
          return json(
            { ok: false, error: message === "Unauthorized" ? "Sign in is required." : message },
            message === "Unauthorized" ? 401 : 403,
          );
        }
      },
    },
  },
});
