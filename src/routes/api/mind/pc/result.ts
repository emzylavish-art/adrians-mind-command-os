import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { completeJob, findAgentByToken } from "@/lib/mind/pc-pairing/coordination.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";

const MAX_RESULT_BYTES = 6 * 1024 * 1024;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/pc/result")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const token = readBearerToken(request);
        if (!token) return json({ ok: false, error: "Agent token required." }, 401);
        const agent = await findAgentByToken(token);
        if (!agent) return json({ ok: false, error: "Unknown agent token." }, 401);
        const parsed = await readJsonObjectBody(request, MAX_RESULT_BYTES);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        const body = parsed.body;
        if (typeof body.ok !== "boolean") return json({ ok: false, error: "An explicit execution result is required." }, 400);
        const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
        if (!jobId) return json({ ok: false, error: "jobId required." }, 400);
        const job = await completeJob({
          jobId,
          agentId: agent.id,
          ok: body.ok,
          cancelled: body.cancelled === true,
          receiptId: typeof body.receiptId === "string" ? body.receiptId : undefined,
          output: typeof body.output === "string" ? body.output : "",
          outputComplete: body.outputComplete === true,
          buildArtifact: body.buildArtifact,
          error: typeof body.error === "string" ? body.error : "",
        });
        if (!job) return json({ ok: false, error: "Job not found for this agent." }, 404);
        return json({ ok: true, status: job.status, lateOutcome: job.lateOutcome ?? null });
      },
    },
  },
});
