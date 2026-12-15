import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { appendJobEvent, findAgentByToken, listJobEvents, readJob } from "@/lib/mind/pc-pairing/coordination.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/pc/events")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const token = readBearerToken(request);
        const agent = token ? await findAgentByToken(token) : null;
        if (!agent) return json({ ok: false, error: "Unknown agent token." }, 401);
        const parsed = await readJsonObjectBody(request, 65_536);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        const body = parsed.body;
        const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
        const type = typeof body.type === "string" ? body.type.trim() : "";
        if (body.payload !== undefined && (!body.payload || typeof body.payload !== "object" || Array.isArray(body.payload))) {
          return json({ ok: false, error: "Event payload must be a JSON object." }, 400);
        }
        const payload = body.payload ? (body.payload as Record<string, unknown>) : {};
        if (!jobId || !type) return json({ ok: false, error: "jobId and type are required." }, 400);
        if (JSON.stringify(payload).length > 50_000) return json({ ok: false, error: "Event payload is too large." }, 413);
        const event = await appendJobEvent({ jobId, agentId: agent.id, type, payload });
        if (!event) return json({ ok: false, error: "Kimi job not found for this agent." }, 404);
        return json({ ok: true, eventId: event.id });
      },
      GET: async ({ request }) => {
        let ownerId: string;
        try {
          ownerId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Events could not verify your session." }, status);
        }
        const params = new URL(request.url).searchParams;
        const jobId = params.get("jobId") || "";
        const after = params.get("after") || undefined;
        if (after && !Number.isFinite(Date.parse(after.split("|")[0] ?? ""))) {
          return json({ ok: false, error: "Invalid event cursor." }, 400);
        }
        try {
          const job = await readJob(jobId);
          if (!job || job.ownerId !== ownerId) return json({ ok: false, error: "Kimi job not found." }, 404);
          const events = await listJobEvents(ownerId, jobId, Math.min(500, Math.max(1, Number(params.get("limit")) || 200)), after);
          const last = events.at(-1);
          return json({ ok: true, events, nextCursor: last ? `${last.createdAt}|${last.id}` : null });
        } catch {
          return json({ ok: false, error: "Events are temporarily unavailable." }, 503);
        }
      },
    },
  },
});
