import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { getSql } from "@/lib/db";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { callRegistryTool } from "@/lib/mind/mcp/registry";
import { mcpPublicException, toMcpCallContract } from "@/lib/mind/mcp/call-contract";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

export const Route = createFileRoute("/api/mind/mcp/call")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const originCheck = assertSameOrigin(request);
          if (!originCheck.ok) return json({ ok: false, error: originCheck.error }, 403);
          const userId = await requireUserId(readBearerToken(request));
          const { haltIsOn } = await import("@/lib/mind/halt.server");
          if (await haltIsOn(userId)) {
            return json({ ok: false, status: "error", text: "Emergency stop is on. No MCP tool was called." }, 403);
          }
          const parsed = await readJsonObjectBody(request, 262_144);
          if (!parsed.ok) return json({ ok: false, status: "error", text: parsed.error }, parsed.status);
          const body = parsed.body;
          const serverId = typeof body.serverId === "string" ? body.serverId.trim().slice(0, 80) : "";
          const tool = typeof body.tool === "string" ? body.tool.trim().slice(0, 80) : "";
          if (!serverId || !tool) return json({ ok: false, status: "error", text: "serverId and tool are required. Nothing was called." }, 400);
          if (body.args !== undefined && (typeof body.args !== "object" || body.args === null || Array.isArray(body.args))) {
            return json({ ok: false, status: "error", text: "args must be a JSON object. Nothing was called." }, 400);
          }
          const { databaseConfigured } = await import("@/lib/mind/mcp/registry-store");
          const registryDb = databaseConfigured() ? await getSql() : null;
          const started = Date.now();
          const result = await callRegistryTool({
            userId,
            serverId,
            tool,
            args: body.args ? (body.args as Record<string, unknown>) : {},
            getSql,
            registryDb,
            isHalted: haltIsOn,
          });
          return json(toMcpCallContract({ ...result, ms: Date.now() - started }), 200);
        } catch (error) {
          const failure = mcpPublicException(error);
          return json({ ok: false, status: "error", text: failure.message }, failure.status);
        }
      },
    },
  },
});
