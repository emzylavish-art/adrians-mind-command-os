import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { machineRequired } from "@/lib/mind/kimi/account-workspace";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { haltIsOn } from "@/lib/mind/halt.server";
import { recordPermissionCenterEvent } from "@/lib/mind/permission-center.server";
import { createPcApproval } from "@/lib/mind/pc-pairing/approvals";
import { onlineAgents } from "@/lib/mind/pc-pairing/coordination.server";
import { createHostedTerminalApproval, runHostedTerminal } from "@/lib/mind/kimi/hosted/shell.server.ts";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/build/terminal")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return json({ ok: false, error: origin.error }, 403);
        let ownerId: string;
        try {
          ownerId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Terminal approval could not verify your session." }, status);
        }
        try {
          if (await haltIsOn(ownerId)) return json({ ok: false, error: "Emergency stop is on. Terminal approval was not created." }, 403);
        } catch {
          return json({ ok: false, error: "Emergency stop status is unavailable. Terminal approval was not created." }, 503);
        }
        const parsed = await readJsonObjectBody(request, 8_192);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        const body = parsed.body;
        try {
          const online = await onlineAgents(ownerId);
          const selected = typeof body.agentId === "string" ? body.agentId : "";
          if (!selected && online.length > 1) return json({ ok: false, error: "Choose the intended computer. No default target was substituted." }, 409);
          const agent = selected === "hosted" ? undefined : selected ? online.find((item) => item.id === selected) : online[0];
          if (selected && selected !== "hosted" && !agent) return json({ ok: false, error: "The selected computer is unavailable. No replacement target was chosen." }, 409);
          if (agent?.capabilities && (!agent.capabilities.shell || agent.capabilities.busy)) return json({ ok: false, error: "The selected computer is not ready for shell execution." }, 409);
          if (typeof body.command === "string" && body.command.trim().length > 500) {
            return json({ ok: false, error: "command exceeds 500 characters." }, 400);
          }
          const command = typeof body.command === "string" ? body.command.trim() : "";
          if (!command) return json({ ok: false, error: "command is required." }, 400);
          if (!agent) {
            if (ownerId !== "dev-user") return json({ ok: false, error: machineRequired }, 409);
            if (body.confirm === true) {
              const result = await runHostedTerminal({
                id: typeof body.approvalId === "string" ? body.approvalId : "",
                token: typeof body.token === "string" ? body.token : "",
                command,
              });
              await recordPermissionCenterEvent(ownerId, {
                requester: "build-terminal",
                action: "terminal",
                target: command,
                kind: result.ok ? "executed" : "refused",
                actor: result.ok ? "owner" : "system",
                status: result.ok ? "approved" : "denied",
                emergencyStopOn: false,
                detail: result.ok ? `Executed owner-approved hosted terminal command.` : result.error || "Terminal command refused.",
              });
              return json({ ok: result.ok, text: result.text, error: result.error, hosted: true }, result.ok ? 200 : 400);
            }
            await recordPermissionCenterEvent(ownerId, {
              requester: "build-terminal",
              action: "terminal",
              target: command,
              kind: "requested",
              actor: "agent",
              status: "pending",
              emergencyStopOn: false,
              detail: "Awaiting exact owner approval for hosted terminal command.",
            });
            return json({ ok: true, hosted: true, approval: createHostedTerminalApproval(command) }, 202);
          }
          const approval = createPcApproval({ ownerId, command, agentId: agent.id, agentLabel: agent.label });
          return json({ ok: true, approval: { id: approval.id, token: approval.token, command: approval.command, agentId: approval.agentId, agentLabel: approval.agentLabel, expiresAt: approval.expiresAt, status: approval.status } }, 202);
        } catch {
          return json({ ok: false, error: "Terminal request could not be completed." }, 503);
        }
      },
    },
  },
});
