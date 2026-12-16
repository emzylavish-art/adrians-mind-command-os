import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { consumePcApproval } from "@/lib/mind/pc-pairing/approvals";
import { haltIsOn } from "@/lib/mind/halt.server";
import { recordPermissionCenterEvent } from "@/lib/mind/permission-center.server";
import { runOnPairedAgent } from "@/lib/mind/pc-pairing/run";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/pc/approve")({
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
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Approval could not verify your session." }, status);
        }
        try {
          if (await haltIsOn(userId)) {
            await recordPermissionCenterEvent(userId, { requester: "pc-companion", action: "terminal", target: "halted-pc-approval", kind: "refused", actor: "system", status: "denied", emergencyStopOn: true, detail: "Emergency stop is on. Paired PC approval was not consumed." });
            return json({ ok: false, error: "Emergency stop is on. Approval was not consumed. Nothing ran." }, 403);
          }
        } catch {
          return json({ ok: false, error: "Emergency stop status is unavailable. Approval was not consumed." }, 503);
        }
        const parsed = await readJsonObjectBody(request, 8_192);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        const body = parsed.body;
        const approvalId = typeof body.approvalId === "string" ? body.approvalId.trim() : "";
        const token = typeof body.token === "string" ? body.token.trim() : "";
        if (!approvalId || !token) {
          return json({ ok: false, error: "approvalId and token are required." }, 400);
        }
        const consumed = consumePcApproval({
          ownerId: userId,
          approvalId,
          token,
          expectedCommand: typeof body.command === "string" ? body.command : undefined,
        });
        if (!consumed.ok) {
          return json({ ok: false, error: consumed.error }, 403);
        }
        await recordPermissionCenterEvent(userId, { requester: consumed.record.agentLabel || "pc-companion", action: "terminal", target: consumed.record.command, kind: "approved", actor: "owner", status: "approved", emergencyStopOn: false, detail: `Owner approved exact paired PC command on ${consumed.record.agentLabel}.` });
        try {
          const result = await runOnPairedAgent({
            ownerId: userId,
            agentId: consumed.record.agentId ?? undefined,
            command: consumed.record.command,
            cwd: consumed.record.cwd,
            confirm: true,
          });
          if (!result) {
            return json({
              ok: false,
              error: "Approval was consumed, but no paired PC is online. Nothing ran.",
              approvalId: consumed.record.id,
            });
          }
          return json({
            ok: result.ok,
            status: result.status,
            text: result.text,
            data: result.data,
            approvalId: consumed.record.id,
          });
        } catch {
          return json({ ok: false, error: "Approval was consumed, but dispatch failed.", approvalId: consumed.record.id }, 503);
        }
      },
    },
  },
});
