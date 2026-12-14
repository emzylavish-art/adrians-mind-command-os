import { createFileRoute } from "@tanstack/react-router";
import { requireUserId, UnauthorizedError } from "../../../lib/auth/verify.server.ts";
import { assertSameOrigin } from "../../../lib/mind/connectors/oauth-csrf.ts";
import { listReceipts, recordReceipt } from "../../../lib/mind/receipts.server.ts";

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export const Route = createFileRoute("/api/mind/receipts")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const same = assertSameOrigin(request);
        if (!same.ok) return json({ ok: false, error: same.error }, 403);
        const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || undefined;
        let userId: string;
        try {
          userId = await requireUserId(bearer);
        } catch (error) {
          if (error instanceof UnauthorizedError) {
            return json({ ok: false, error: "Sign in is required." }, 401);
          }
          throw error;
        }
        const parsed = await request.json().catch(() => null);
        const body = parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? parsed as { operation?: unknown; state?: unknown; action?: unknown; detail?: unknown }
          : {};
        if (body.operation === "list") {
          const receipts = await listReceipts(userId);
          return json({ ok: true, receipts });
        }
        if (body.operation !== undefined && body.operation !== "record") {
          return json({ ok: false, error: "Unknown receipt operation. Nothing was recorded." }, 400);
        }
        const state = body.state === "EXECUTED" ? "EXECUTED" : body.state === "PROPOSED" ? "PROPOSED" : null;
        const action = typeof body.action === "string" ? body.action.trim() : "";
        if (!state || !action) return json({ ok: false, error: "A receipt needs a state and an action. Nothing was recorded." }, 400);
        const detail = typeof body.detail === "string" ? body.detail : "";
        const receipt = await recordReceipt(userId, { state, action, detail });
        return json({ ok: true, receipt });
      },
    },
  },
});
