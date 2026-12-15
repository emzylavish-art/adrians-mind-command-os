import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { deviceReadiness, listAgents, onlineAgents } from "@/lib/mind/pc-pairing/coordination.server";
import { managedBuildBinding, isManagedBuildAgent, managedBuildReady } from "@/lib/mind/kimi/managed-build-authority";
import { adrianPcEnabled, runAdrianPc } from "@/lib/mind/adrian-pc.server";
import { ownerScreenshotReader } from "@/lib/mind/pc-vision.server";
import { haltIsOn, readHaltState } from "@/lib/mind/halt.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/pc/status")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let userId: string;
        try {
          userId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Device status could not verify your session." }, status);
        }
        try {
          const binding = managedBuildBinding();
          const registered = await listAgents(userId);
          const hosted = registered.find(a => isManagedBuildAgent(userId, a.id));
          const agents = registered.filter(a => a.id !== binding?.id).map((a) => ({
            id: a.id,
            label: a.label,
            registeredAt: a.registeredAt,
            lastSeenAt: a.lastSeenAt,
            readiness: deviceReadiness(a),
            capabilities: a.capabilities ?? null,
            legacyFileProtocol: a.fileProtocol ?? null,
          }));
          const online = (await onlineAgents(userId)).filter(a => a.id !== binding?.id).map((a) => a.id);
          return json({
            ok: true,
            stopState: await readHaltState(userId),
            agents,
            onlineAgentIds: online,
            hostedBuild: hosted ? { id: hosted.id, label: "Isolated hosted Build worker", online: deviceReadiness(hosted).online, ready: deviceReadiness(hosted).online && managedBuildReady(hosted) && Boolean(process.env.ADRIAN_HOSTED_BUILD_XAI_KEY?.trim()) } : null,
            detail: online.length
              ? `${online.length} paired PC agent(s) online.`
              : "No paired PC online. Register an agent via POST /api/mind/pc/register, then poll /api/mind/pc/jobs.",
          });
        } catch {
          return json({ ok: false, error: "Device status is temporarily unavailable." }, 503);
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
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Device control could not verify your session." }, status);
        }
        if (!adrianPcEnabled()) {
          return json({ ok: false, ran: false, error: "This website cannot control the PC. Open the installed Adrian's Mind app." }, 409);
        }
        const parsed = await readJsonObjectBody(request, 16_384);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        const text = typeof parsed.body.text === "string" ? parsed.body.text : "";
        try {
          const halted = await haltIsOn(userId);
          const result = await runAdrianPc({ text, halted, readImage: ownerScreenshotReader(userId) });
          return json({ ok: true, ran: result.ran, output: result.output });
        } catch {
          return json({ ok: false, ran: false, error: "Device action could not be completed." }, 503);
        }
      },
    },
  },
});
