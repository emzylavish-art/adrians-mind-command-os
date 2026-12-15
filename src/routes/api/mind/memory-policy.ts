import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { readOwnerMemoryPolicy, writeOwnerMemoryPolicy } from "@/lib/mind/memory/policy.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function reply(body: unknown, status = 200) { return Response.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } }); }
async function owner(request: Request) {
  return requireUserId(readBearerToken(request));
}

export const Route = createFileRoute("/api/mind/memory-policy")({
  server: { handlers: {
    GET: async ({ request }) => {
      let userId: string;
      try { userId = await owner(request); }
      catch (error) {
        const status = sessionErrorStatus(error);
        return reply({ ok: false, error: status === 401 ? "Sign in is required." : "Account memory privacy could not verify your session." }, status);
      }
      try { return reply({ ok: true, policy: await readOwnerMemoryPolicy(userId) }); }
      catch { return reply({ ok: false, error: "Account memory privacy is unavailable." }, 503); }
    },
    POST: async ({ request }) => {
      const origin = assertSameOrigin(request);
      if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
      let userId: string;
      try { userId = await owner(request); }
      catch (error) {
        const status = sessionErrorStatus(error);
        return reply({ ok: false, error: status === 401 ? "Sign in is required." : "Account memory privacy could not verify your session." }, status);
      }
      const parsed = await readJsonObjectBody(request, 1000);
      if (!parsed.ok) return reply({ ok: false, error: parsed.status === 413 ? parsed.error : "Invalid memory setting." }, parsed.status);
      const row = parsed.body;
      if (typeof row.suspended !== "boolean" || !Number.isSafeInteger(row.expectedRevision)) return reply({ ok: false, error: "Load the current memory setting first." }, 400);
      const result = await writeOwnerMemoryPolicy(userId, row.suspended, row.expectedRevision as number);
      return reply(result, result.ok ? 200 : result.conflict ? 409 : 503);
    },
  } },
});
