import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { requireUserId } from "@/lib/auth/verify.server";
import { SessionResolutionError } from "@/lib/auth/session-resolution";
import { listPendingApprovals } from "@/lib/mind/pc-pairing/approvals";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/pc/approvals")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const userId = await requireUserId(readBearerToken(request));
          const approvals = listPendingApprovals(userId);
          return json({
            ok: true,
            approvals: approvals.map((a) => ({
              id: a.id,
              token: a.token,
              command: a.command,
              agentId: a.agentId,
              agentLabel: a.agentLabel,
              createdAt: a.createdAt,
              expiresAt: a.expiresAt,
              status: a.status,
            })),
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unauthorized";
          if (message !== "Unauthorized" && /ENOENT|EROFS|EACCES|EPERM|read-only/i.test(message)) {
            return json({ ok: true, approvals: [], detail: "No computer approvals are stored on this host." });
          }
          const status = message === "Unauthorized" ? 401 : error instanceof SessionResolutionError ? error.status : 403;
          return json(
            { ok: false, error: message === "Unauthorized" ? "Sign in is required." : message },
            status,
          );
        }
      },
    },
  },
});
