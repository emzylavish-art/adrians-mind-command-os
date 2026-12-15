import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { allowMindRequest } from "@/lib/mind/limits";
import { readHaltState } from "@/lib/mind/halt.server";
import { runExternalFleetStep } from "@/lib/mind/fleet-external";
import { executeConnectedFleetStep } from "@/lib/mind/fleet-connected-adapters.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function reply(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/fleet/execute")({
  server: { handlers: { POST: async ({ request }) => {
    const origin = assertSameOrigin(request);
    if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
    let owner: string;
    try { owner = await requireUserId(readBearerToken(request)); }
    catch (error) {
      const status = sessionErrorStatus(error);
      return reply({ ok: false, error: status === 401 ? "Sign in is required." : "Execution could not verify your session." }, status);
    }
    if (!allowMindRequest("fleet_external", owner, 6)) return reply({ ok: false, error: "Too many connected execution requests. Wait before trying again." }, 429);
    const parsed = await readJsonObjectBody(request, 2000);
    if (!parsed.ok) return reply({ ok: false, error: parsed.status === 413 ? "The execution request is too large." : "Invalid execution input." }, parsed.status);
    const data = parsed.body;
    if (typeof data.runId !== "string" || !data.runId.trim() || typeof data.approvalId !== "string" || !data.approvalId.trim()) {
      return reply({ ok: false, error: "A saved run and exact authorization are required." }, 400);
    }
    const input = { runId: data.runId, approvalId: data.approvalId };
    try {
      const result = await runExternalFleetStep(await getSql(), owner, input, { stop: () => readHaltState(owner), execute: operation => executeConnectedFleetStep(owner, operation) });
      return reply(result, result.ok ? 200 : 409);
    } catch { return reply({ ok: false, error: "The execution receipt could not be read or saved. Check the run before any replacement; no automatic retry will occur." }, 503); }
  } } },
});
