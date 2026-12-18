import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { requireUserId } from "@/lib/auth/verify.server";
import { SessionResolutionError } from "@/lib/auth/session-resolution";
import { listRegistryTools } from "@/lib/mind/mcp/registry";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

export const Route = createFileRoute("/api/mind/mcp/tools")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const userId = await requireUserId(readBearerToken(request));
          const { haltIsOn } = await import("@/lib/mind/halt.server");
          const tools = await listRegistryTools(userId, undefined, { isHalted: haltIsOn });
          return json({ ok: true, tools });
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unauthorized";
          const status = message === "Unauthorized" ? 401 : error instanceof SessionResolutionError ? error.status : 403;
          return json({ ok: false, error: message === "Unauthorized" ? "Sign in is required." : message }, status);
        }
      },
    },
  },
});
