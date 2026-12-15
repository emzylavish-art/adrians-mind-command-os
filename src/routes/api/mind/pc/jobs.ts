import { readBearerToken } from "@/lib/auth/bearer";
import { haltIsOn } from "@/lib/mind/halt.server";
import { managedBuildBinding, managedJobAllowed, managedJobProjectAvailable, isManagedBuildAgent } from "@/lib/mind/kimi/managed-build-authority";
import { getSql } from "@/lib/db";
import { handleManagedInference } from "@/lib/mind/kimi/managed-inference.server";
import { createFileRoute } from "@tanstack/react-router";
import { acceptJob, claimNextJob, findAgentByToken, offerNextJob, readJob, recordCapabilities, recordFileProtocol, requestJobCancel, touchAgent } from "@/lib/mind/pc-pairing/coordination.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

async function authenticate(request: Request) {
  const token = readBearerToken(request);
  return token ? await findAgentByToken(token) : null;
}

export const Route = createFileRoute("/api/mind/pc/jobs")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const agent = await authenticate(request);
        if (!agent) return json({ ok: false, error: "Valid agent token required." }, 401);
        const parsed = await readJsonObjectBody(request, 655_360);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        const body = parsed.body;
        if (body.action === "managed-inference") return handleManagedInference(agent, body, request.signal);
        if (body.action === "heartbeat") {
          const saved = await recordCapabilities(agent.id, body.capabilities);
          if (!saved) return json({ ok: false, error: "A valid explicit device capability manifest is required." }, 400);
          await touchAgent(agent.id);
          return json({ ok: true, capabilitiesRecorded: true });
        }
        if (typeof body.jobId !== "string" || !body.jobId.trim() || typeof body.receiptId !== "string" || !/^[a-f0-9]{32}$/.test(body.receiptId)) {
          return json({ ok: false, error: "A job ID and delivery receipt are required." }, 400);
        }
        if (await haltIsOn(agent.ownerId)) return json({ ok: false, error: "Emergency stop is on or unavailable." }, 423);
        const jobId = body.jobId.trim();
        const offeredJob = await readJob(jobId);
        if (offeredJob?.agentId === agent.id && !managedJobAllowed(offeredJob)) return json({ ok: false, error: "Worker binding is unavailable. Nothing was started." }, 409);
        if (offeredJob?.agentId === agent.id && offeredJob.payload?.artifactName && request.headers.get("x-adrian-build-artifact") !== "1") {
          return json({ ok: false, error: "Update the Companion before claiming this Build output job." }, 409);
        }
        if (offeredJob?.agentId === agent.id && offeredJob.payload?.expectedBranch &&
            request.headers.get("x-adrian-build-review") !== "1") {
          return json({ ok: false, error: "Update the Companion before claiming this reviewed Build job." }, 409);
        }
        const job = await acceptJob(agent.id, jobId, body.receiptId);
        if (!job) return json({ ok: true, accepted: false });
        return json({ ok: true, accepted: true, status: job.status });
      },
      GET: async ({ request }) => {
        const agent = await authenticate(request);
        if (!agent) return json({ ok: false, error: "Valid agent token required." }, 401);
        await touchAgent(agent.id);
        const requestedJobId = new URL(request.url).searchParams.get("jobId");
        if (requestedJobId) {
          let job = await readJob(requestedJobId);
          if (!job || job.agentId !== agent.id || job.ownerId !== agent.ownerId) return json({ ok: false, error: "Job not found." }, 404);
          const managedUnavailable = job.payload?.runtimeKind === "managed-hosted" && (!managedJobAllowed(job) || !await managedJobProjectAvailable(await getSql(), job));
          if (["queued", "running", "cancel_requested"].includes(job.status) && (managedUnavailable || await haltIsOn(agent.ownerId))) {
            const cancelled = await requestJobCancel(agent.ownerId, job.id);
            job = cancelled ?? await readJob(job.id);
            if (!job || job.status === "queued" || job.status === "running") return json({ ok: false, error: "Stop state could not be confirmed. Do not start or continue execution." }, 503);
          }
          return json({ ok: true, job: { id: job.id, kind: job.kind, status: job.status, error: job.error || "" } });
        }
        if (await haltIsOn(agent.ownerId)) {
          return json({ ok: true, job: null, detail: "Emergency stop is on or unavailable. Job stayed queued." });
        }
        const offer = new URL(request.url).searchParams.get("delivery") === "offer";
        if (agent.id === managedBuildBinding()?.id && (!offer || !isManagedBuildAgent(agent.ownerId, agent.id))) return json({ ok: true, job: null, detail: "The isolated worker requires reviewed delivery." });
        await recordFileProtocol(agent.id, offer);
        const job = offer ? await offerNextJob(agent.id) : await claimNextJob(agent.id);
        if (!job) return json({ ok: true, job: null });
        if (!managedJobAllowed(job) || (job.payload?.runtimeKind === "managed-hosted" && !await managedJobProjectAvailable(await getSql(), job))) {
          await requestJobCancel(agent.ownerId, job.id);
          return json({ ok: true, job: null, detail: "The managed job is no longer authorized." });
        }
        if (job.payload?.artifactName && request.headers.get("x-adrian-build-artifact") !== "1") {
          return json({ ok: true, job: null, detail: "This Build output job is held for an updated Companion." });
        }
        if (job.payload?.expectedBranch && request.headers.get("x-adrian-build-review") !== "1") {
          return json({ ok: true, job: null, detail: "A reviewed Build job is held for an updated Companion." });
        }
        return json({
          ok: true,
          offered: offer,
          job: {
            id: job.id,
            agentId: agent.id,
            kind: job.kind,
            payload: job.payload ?? {},
            command: job.command,
            confirm: job.confirm,
            createdAt: job.createdAt,
          },
        });
      },
    },
  },
});
