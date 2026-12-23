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
import { runFleetModelStepForUser } from "@/lib/mind/fleet-model.server";
import { normalizeWorkspace } from "@/lib/mind/workspace";
import { readSnapshot, snapshotRevision } from "@/lib/mind/store";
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
      const sql = await getSql();
      const raw = await readSnapshot(sql, owner);
      const saved = raw ? normalizeWorkspace(raw) : null;
      const run = saved?.runs.find(item => item.id === input.runId);
      if (run?.plan[run.step]?.tool === "model") {
        if (run.persistent?.enabled) return reply({ ok: false, run, error: "Persistent model steps are dispatched only by the hosted worker after its free-only, check-in and duration gates." }, 409);
        const model = await runFleetModelStepForUser(owner, {
          runId: input.runId,
          approvalId: input.approvalId,
          expectedRevision: snapshotRevision(raw),
          freeOnly: false,
          allowPaid: true,
        });
        const returned = model.ok ? model.workspace.runs.find(item => item.id === input.runId) : undefined;
        const completed = !!model.ok && returned?.modelOperation?.state === "completed";
        const message = model.ok ? model.message : model.error;
        return reply({ ok: completed, ...(returned ? { run: returned } : {}), ...(completed ? { message } : { error: message || "The model step did not return a confirmed answer." }) }, completed ? 200 : 409);
      }
      const result = await runExternalFleetStep(sql, owner, input, { stop: () => readHaltState(owner), execute: operation => executeConnectedFleetStep(owner, operation) });
      return reply(result, result.ok ? 200 : 409);
    } catch { return reply({ ok: false, error: "The execution receipt could not be read or saved. Check the run before any replacement; no automatic retry will occur." }, 503); }
  } } },
});
