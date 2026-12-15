import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { findAgentByToken, registerAgent, unregisterAgent } from "@/lib/mind/pc-pairing/coordination.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/pc/register")({
  server: {
    handlers: {
      DELETE: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return json({ ok: false, error: origin.error }, 403);
        const bearer = readBearerToken(request);
        const query = new URL(request.url).searchParams;
        if (query.get("self") === "1") {
          const agent = bearer ? await findAgentByToken(bearer) : null;
          if (!agent) return json({ ok: false, error: "Valid agent token required." }, 401);
          return json({ ok: await unregisterAgent(agent.ownerId, agent.id) });
        }
        let ownerId: string;
        try {
          ownerId = await requireUserId(bearer);
        } catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Registration could not verify your session." }, status);
        }
        try {
          const id = query.get("agentId") ?? "";
          if (!await unregisterAgent(ownerId, id)) return json({ ok: false, error: "Agent not found." }, 404);
          return json({ ok: true });
        } catch {
          return json({ ok: false, error: "Agent removal is temporarily unavailable." }, 503);
        }
      },
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return json({ ok: false, error: origin.error }, 403);
        let userId: string;
        try {
          userId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Registration could not verify your session." }, status);
        }
        const parsed = await readJsonObjectBody(request, 8_192);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        const body = parsed.body;
        try {
          const result = await registerAgent({
            ownerId: userId,
            label: typeof body.label === "string" ? body.label : undefined,
            pairingSecret: typeof body.pairingSecret === "string" ? body.pairingSecret : undefined,
            expectedPairingSecret: process.env.MIND_PC_PAIRING_SECRET,
          });
          if (!result.ok) return json(result, 403);
          return json({
            ok: true,
            agentId: result.agentId,
            agentToken: result.agentToken,
            label: result.label,
            pollUrl: "/api/mind/pc/jobs",
            resultUrl: "/api/mind/pc/result",
            note: "Store agentToken on the PC agent only. It is shown once.",
          });
        } catch {
          return json({ ok: false, error: "Agent registration is temporarily unavailable." }, 503);
        }
      },
    },
  },
});
