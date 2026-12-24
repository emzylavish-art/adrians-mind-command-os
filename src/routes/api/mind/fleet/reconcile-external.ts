import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { getSql, type Sql } from "@/lib/db";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { allowMindRequest } from "@/lib/mind/limits";
import {
  reconcileExternalFleetOperationForUser,
  type ExternalFleetReconciliationResult,
} from "@/lib/mind/fleet-external";
import type { FleetExternalResolution } from "@/lib/mind/fleet";
import { readJsonObjectBody } from "@/lib/mind/request-body";

const CONFIRMATION = "reconcile-external-outcome";
const RATE_LIMIT_BUCKET = "fleet_reconcile_external";
const RATE_LIMIT = 8;

function reply(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export type FleetExternalReconciliationRouteDependencies = {
  authenticate: (request: Request) => Promise<string>;
  getSql: () => Promise<Sql>;
  allowRequest: (bucket: string, owner: string, limit: number) => boolean;
  reconcile: (
    sql: Sql,
    owner: string,
    input: { runId: string; operationId: string; disposition: FleetExternalResolution },
  ) => Promise<ExternalFleetReconciliationResult>;
};

const productionDependencies: FleetExternalReconciliationRouteDependencies = {
  authenticate: (request) => requireUserId(readBearerToken(request)),
  getSql,
  allowRequest: allowMindRequest,
  reconcile: reconcileExternalFleetOperationForUser,
};

/** Owner-reviewed resolver. It has no provider-call dependency and never retries dispatch. */
export async function handleFleetExternalReconciliationRequest(
  request: Request,
  deps: FleetExternalReconciliationRouteDependencies = productionDependencies,
): Promise<Response> {
  const origin = assertSameOrigin(request);
  if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
  let owner: string;
  try {
    owner = await deps.authenticate(request);
  } catch (error) {
    const status = sessionErrorStatus(error);
    return reply({
      ok: false,
      error: status === 401 ? "Sign in is required." : "External reconciliation could not verify your session.",
    }, status);
  }
  const parsed = await readJsonObjectBody(request, 2000);
  if (!parsed.ok) return reply({
    ok: false,
    error: parsed.status === 413 ? "The reconciliation request is too large." : "Invalid external reconciliation input.",
  }, parsed.status);
  const body = parsed.body;
  if (body.confirm !== CONFIRMATION
    || (body.ownerId !== undefined && body.ownerId !== owner)
    || typeof body.runId !== "string" || !body.runId.trim() || body.runId.length > 200
    || typeof body.operationId !== "string" || !body.operationId.trim() || body.operationId.length > 200
    || (body.disposition !== "confirmed_not_sent" && body.disposition !== "confirmed_dispatched_no_result")) {
    return reply({ ok: false, error: "Confirm the exact saved external operation and choose one reviewed outcome." }, 400);
  }
  if (!deps.allowRequest(RATE_LIMIT_BUCKET, owner, RATE_LIMIT)) {
    return reply({ ok: false, error: "Too many reconciliation attempts. Wait before trying again." }, 429);
  }
  try {
    const result = await deps.reconcile(await deps.getSql(), owner, {
      runId: body.runId,
      operationId: body.operationId,
      disposition: body.disposition,
    });
    return reply(result, result.ok ? 200 : 409);
  } catch {
    return reply({ ok: false, error: "The external operation could not be reconciled. It remains fenced; no provider call was started." }, 503);
  }
}

export const Route = createFileRoute("/api/mind/fleet/reconcile-external")({
  server: {
    handlers: { POST: async ({ request }) => handleFleetExternalReconciliationRequest(request) },
  },
});
