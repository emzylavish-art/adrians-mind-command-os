import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { denyPcApproval } from "@/lib/mind/pc-pairing/approvals";
import { recordPermissionCenterEvent } from "@/lib/mind/permission-center.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/pc/deny")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const originCheck = assertSameOrigin(request);
        if (!originCheck.ok) return json({ ok: false, error: originCheck.error }, 403);
        let userId: string;
        try {
          userId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Denial could not verify your session." }, status);
        }
        const parsed = await readJsonObjectBody(request, 4_096);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        const approvalId = typeof parsed.body.approvalId === "string" ? parsed.body.approvalId.trim() : "";
        const token = typeof parsed.body.token === "string" ? parsed.body.token.trim() : "";
        if (!approvalId || !token) {
          return json({ ok: false, error: "approvalId and token are required." }, 400);
        }
        const denied = denyPcApproval({ ownerId: userId, approvalId, token });
        if (!denied.ok) {
          return json({ ok: false, error: denied.error }, 403);
        }
        await recordPermissionCenterEvent(userId, { requester: "pc-companion", action: "terminal", target: approvalId, kind: "denied", actor: "owner", status: "denied", detail: "Owner denied paired PC approval. Nothing ran." });
        return json({ ok: true, status: "denied", approvalId });
      },
    },
  },
});
