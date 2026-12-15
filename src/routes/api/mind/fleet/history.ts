import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { clearFinishedRuns } from "@/lib/mind/fleet";
import { readJsonObjectBody } from "@/lib/mind/request-body";
import { updateOwnerWorkspace } from "@/lib/mind/store";

function reply(data: unknown, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } }); }

export const Route = createFileRoute("/api/mind/fleet/history")({ server: { handlers: { POST: async ({ request }) => {
  const origin = assertSameOrigin(request);
  if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
  let owner: string;
  try { owner = await requireUserId(readBearerToken(request)); }
  catch (error) {
    const status = sessionErrorStatus(error);
    return reply({ ok: false, error: status === 401 ? "Sign in is required." : "History could not verify your session." }, status);
  }
  const parsed = await readJsonObjectBody(request, 25_000);
  if (!parsed.ok) return reply({ ok: false, error: parsed.status === 413 ? "The selected history is too large." : "Confirm the exact finished run records to delete." }, parsed.status);
  const body = parsed.body;
  if (body.confirm !== "delete-finished-run-history" || !Array.isArray(body.runIds) || body.runIds.length > 200 || body.runIds.some(id => typeof id !== "string")) {
    return reply({ ok: false, error: "Confirm the exact finished run records to delete." }, 400);
  }
  try {
    const ids = body.runIds as string[];
    const removedIds = await updateOwnerWorkspace(await getSql(), owner, current => {
      const workspace = clearFinishedRuns(current, ids);
      const remaining = new Set(workspace.runs.map(run => run.id));
      return { workspace, result: current.runs.filter(run => !remaining.has(run.id)).map(run => run.id) };
    });
    return reply({ ok: true, removedIds });
  } catch { return reply({ ok: false, error: "History deletion was not confirmed. Refresh the saved history before trying again." }, 503); }
} } } });
