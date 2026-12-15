import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { requestJobCancel, readJob } from "@/lib/mind/pc-pairing/coordination.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/build/cancel")({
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
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Job cancellation could not verify your session." }, status);
        }
        const parsed = await readJsonObjectBody(request, 4_096);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        const jobId = typeof parsed.body.jobId === "string" ? parsed.body.jobId.trim() : "";
        if (!jobId) return json({ ok: false, error: "jobId is required." }, 400);
        try {
          const existing = await readJob(jobId);
          if (!existing || existing.ownerId !== ownerId || existing.kind !== "kimi-acp") return json({ ok: false, error: "Kimi job not found." }, 404);
          const job = await requestJobCancel(ownerId, jobId);
          if (!job) return json({ ok: false, error: "This Kimi job is already settled." }, 409);
          return json({ ok: true, jobId: job.id, status: job.status });
        } catch {
          return json({ ok: false, error: "Job cancellation could not be confirmed." }, 503);
        }
      },
    },
  },
});
