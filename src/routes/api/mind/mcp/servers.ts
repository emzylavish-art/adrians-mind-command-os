/**
 * MCP registry HTTP API.
 *
 * Anonymous GET returns 401 "Sign in is required." — correct for this REST
 * surface. The in-app Tools UI normally uses the soft-auth server function
 * (typed `unauthenticated`). A browser-side transport failure can trigger
 * one authenticated, read-only REST fallback. Keep the anonymous 401.
 */
import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { getSql } from "@/lib/db";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { mcpPublicException } from "@/lib/mind/mcp/call-contract";
import {
  listRegistryServers,
  registerExternalServer,
  removeRegistryServer,
  setServerEnabled,
} from "@/lib/mind/mcp/registry";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

export const Route = createFileRoute("/api/mind/mcp/servers")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const userId = await requireUserId(readBearerToken(request));
          const { databaseConfigured } = await import("@/lib/mind/mcp/registry-store");
          const db = databaseConfigured() ? await getSql() : null;
          const view = new URL(request.url).searchParams.get("view") ?? "registry";
          if (view === "saved") {
            // No durable database: nothing can be saved, so an empty list is
            // the truthful read (the registry view already degrades this way;
            // health still reports database_not_configured for diagnostics).
            // Without this guard listConnectedMcp throws NO_DB and the
            // first-run experience is a 500 instead of an empty board.
            if (!db) return json({ ok: true, servers: [] });
            const { listConnectedMcp } = await import("@/lib/mind/connected-mcp.server");
            return json({ ok: true, servers: await listConnectedMcp(db, userId) });
          }
          if (view === "health") {
            // Authenticated, read-only diagnostics. No keys, database URL,
            // OAuth tokens or foreign-user records are included.
            if (!db) return json({ ok: false, code: "database_not_configured", message: "A durable database is required." }, 503);
            let migrated: string[];
            try {
              const rows = await db.query<{ name: string }>("SELECT name FROM _migrations");
              migrated = rows.map((row) => row.name);
            } catch {
              return json({ ok: false, code: "migration_table_unavailable", message: "Migration records could not be read." }, 503);
            }
            const required = ["0005_custom_connection.sql", "0006_ai_providers.sql", "0007_oauth_connections.sql"];
            const migrations = Object.fromEntries(required.map((name) => [name, migrated.includes(name)]));
            if (required.some((name) => !migrated.includes(name))) {
              return json({ ok: false, code: "migrations_pending", migrations }, 503);
            }
            try {
              const rows = await db.query<{ count: number }>(
                "SELECT COUNT(*)::int AS count FROM mind_mcp_registry WHERE user_id = $1",
                [userId],
              );
              // A compact self-diagnostic summary: secret-free, no provider
              // inference, no discovery and no writes.
              let diagnostics: { summary: string; blockers: Record<string, number>; anyOperational: boolean } | null = null;
              try {
                const { buildSelfDiagnosticReport, selfDiagnosticSummary } = await import("@/lib/mind/integration-self-diag");
                const { listRegistryServers } = await import("@/lib/mind/mcp/registry");
                const servers = await listRegistryServers(userId, db);
                const report = buildSelfDiagnosticReport({
                  mcp: servers.map((server) => ({ id: server.id, label: server.label, kind: server.kind, enabled: server.enabled })),
                });
                diagnostics = { summary: selfDiagnosticSummary(report), blockers: report.blockers, anyOperational: report.anyOperational };
              } catch {
                diagnostics = null;
              }
              return json({ ok: true, code: "ready", migrations, savedRegistryRows: rows[0]?.count ?? 0, diagnostics });
            } catch {
              return json({ ok: false, code: "registry_table_unavailable", migrations }, 503);
            }
          }
          if (view !== "registry") return json({ ok: false, code: "unknown_view" }, 400);
          return json({ ok: true, servers: await listRegistryServers(userId, db) });
        } catch (error) {
          const failure = mcpPublicException(error);
          return json({ ok: false, error: failure.message }, failure.status);
        }
      },
      POST: async ({ request }) => {
        try {
          const originCheck = assertSameOrigin(request);
          if (!originCheck.ok) return json({ ok: false, error: originCheck.error }, 403);
          const userId = await requireUserId(readBearerToken(request));
          const { databaseConfigured } = await import("@/lib/mind/mcp/registry-store");
          const db = databaseConfigured() ? await getSql() : null;
          const parsed = await readJsonObjectBody(request, 65_536);
          if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
          const body = parsed.body;
          if (body.action === "toggle" && typeof body.id === "string" && body.id.trim()) {
            return json({ ok: true, servers: await setServerEnabled(userId, body.id.trim(), body.enabled === true, db) });
          }
          if (body.action === "remove" && typeof body.id === "string" && body.id.trim()) {
            return json({ ok: true, servers: await removeRegistryServer(userId, body.id.trim(), db) });
          }
          if (body.action === "register") {
            const env =
              body.env === undefined
                ? undefined
                : body.env && typeof body.env === "object" && !Array.isArray(body.env)
                  ? (body.env as Record<string, unknown>)
                  : null;
            if (env === null) return json({ ok: false, error: "env must be a JSON object." }, 400);
            if (body.args !== undefined && (!Array.isArray(body.args) || body.args.some((item) => typeof item !== "string"))) {
              return json({ ok: false, error: "args must be an array of strings." }, 400);
            }
            const saved = await registerExternalServer(userId, {
              label: typeof body.label === "string" ? body.label : "",
              url: typeof body.url === "string" ? body.url : undefined,
              command: typeof body.command === "string" ? body.command : undefined,
              args: Array.isArray(body.args) ? (body.args as string[]) : undefined,
              token: typeof body.token === "string" ? body.token : undefined,
              env,
              connectTimeoutMs: typeof body.connectTimeoutMs === "number" ? body.connectTimeoutMs : undefined,
              callTimeoutMs: typeof body.callTimeoutMs === "number" ? body.callTimeoutMs : undefined,
            }, db);
            if (!saved.ok) return json(saved, 400);
            return json(saved);
          }
          return json({ ok: false, error: "Unknown action. Use toggle, remove, or register." }, 400);
        } catch (error) {
          const failure = mcpPublicException(error);
          return json({ ok: false, error: failure.message }, failure.status);
        }
      },
    },
  },
});
