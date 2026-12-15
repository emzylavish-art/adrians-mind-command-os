import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "../../../lib/auth/bearer.ts";
import { sessionErrorStatus } from "../../../lib/auth/session-resolution.ts";
import { requireUserId } from "../../../lib/auth/verify.server.ts";
import { assertSameOrigin } from "../../../lib/mind/connectors/oauth-csrf.ts";
import { listReceipts, recordReceipt } from "../../../lib/mind/receipts.server.ts";
import { readJsonObjectBody } from "../../../lib/mind/request-body.ts";

const RECEIPTS_MAX_BODY_BYTES = 16_384;

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/receipts")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const same = assertSameOrigin(request);
        if (!same.ok) return json({ ok: false, error: same.error }, 403);
        let userId: string;
        try {
          userId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return json(
            {
              ok: false,
              error: status === 401 ? "Sign in is required." : "Receipt storage could not verify your session.",
            },
            status,
          );
        }
        const parsed = await readJsonObjectBody(request, RECEIPTS_MAX_BODY_BYTES);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        const body = parsed.body;
        if (body.operation === "list") {
          const receipts = await listReceipts(userId);
          return json({ ok: true, receipts });
        }
        if (body.operation !== undefined && body.operation !== "record") {
          return json({ ok: false, error: "Unsupported receipt operation. Nothing was recorded." }, 400);
        }
        const state = body.state === "EXECUTED" ? "EXECUTED" : body.state === "PROPOSED" ? "PROPOSED" : null;
        const action = typeof body.action === "string" ? body.action.trim() : "";
        if (body.detail !== undefined && typeof body.detail !== "string") {
          return json({ ok: false, error: "Receipt detail must be text. Nothing was recorded." }, 400);
        }
        const detail = typeof body.detail === "string" ? body.detail : "";
        if (!state || !action) return json({ ok: false, error: "A receipt needs a state and an action. Nothing was recorded." }, 400);
        const receipt = await recordReceipt(userId, { state, action, detail });
        return json({ ok: true, receipt });
      },
    },
  },
});
