import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "@/lib/db.ts";
import type { AgentRun } from "@/lib/mind/fleet.ts";
import type { ExternalFleetReconciliationResult } from "@/lib/mind/fleet-external.ts";
import type { FleetExternalReconciliationRouteDependencies } from "./reconcile-external.ts";
import { handleFleetExternalReconciliationRequest } from "./reconcile-external.ts";

const OWNER = "owner-route-fixture";
const ENDPOINT = "https://app.example/api/mind/fleet/reconcile-external";
const validBody = {
  confirm: "reconcile-external-outcome",
  runId: "run-exact-1",
  operationId: "run-exact-1:step-1",
  disposition: "confirmed_not_sent" as const,
};

function request(
  body: unknown = validBody,
  headers: Record<string, string> = { origin: "https://app.example" },
): Request {
  return new Request(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function fixture(
  overrides: Partial<FleetExternalReconciliationRouteDependencies> = {},
  rateLimitDecision = true,
) {
  const calls = { authenticate: 0, rateLimit: 0, sql: 0, reconcile: 0 };
  const seen: {
    owner?: string;
    input?: { runId: string; operationId: string; disposition: "confirmed_not_sent" | "confirmed_dispatched_no_result" };
    rateLimit?: { bucket: string; owner: string; limit: number };
  } = {};
  const sql = {} as Sql;
  const deps: FleetExternalReconciliationRouteDependencies = {
    authenticate: async () => { calls.authenticate++; return OWNER; },
    getSql: async () => { calls.sql++; return sql; },
    allowRequest: (bucket, owner, limit) => {
      calls.rateLimit++;
      seen.rateLimit = { bucket, owner, limit };
      return rateLimitDecision;
    },
    reconcile: async (_sql, owner, input) => {
      calls.reconcile++;
      seen.owner = owner;
      seen.input = input;
      return { ok: false, error: "Fixture keeps the result fenced." };
    },
    ...overrides,
  };
  return { deps, calls, seen, sql };
}

async function bodyOf(response: Response) {
  return (await response.json()) as { ok?: boolean; error?: string; message?: string; run?: unknown };
}

test("cross-origin external reconciliation is blocked before auth, rate limit, SQL, or core reconciliation", async () => {
  const f = fixture();
  const response = await handleFleetExternalReconciliationRequest(
    request(validBody, { origin: "https://attacker.example", "sec-fetch-site": "cross-site" }), f.deps,
  );
  assert.equal(response.status, 403);
  assert.match((await bodyOf(response)).error ?? "", /Cross-origin/);
  assert.deepEqual(f.calls, { authenticate: 0, rateLimit: 0, sql: 0, reconcile: 0 });
});

test("external reconciliation preserves authenticated session failure mapping", async () => {
  for (const scenario of [
    { error: Object.assign(new Error("Unauthorized"), { status: 401 }), status: 401, message: /Sign in is required/ },
    { error: Object.assign(new Error("Session unavailable"), { status: 503 }), status: 503, message: /could not verify your session/ },
  ]) {
    const f = fixture({ authenticate: async () => { throw scenario.error; } });
    const response = await handleFleetExternalReconciliationRequest(request(), f.deps);
    assert.equal(response.status, scenario.status);
    assert.match((await bodyOf(response)).error ?? "", scenario.message);
    assert.equal(f.calls.rateLimit, 0);
    assert.equal(f.calls.sql, 0);
    assert.equal(f.calls.reconcile, 0);
  }
});

test("invalid confirmation, owner identity, and exact-operation fields fail before SQL", async () => {
  for (const body of [
    { ...validBody, confirm: "" },
    { ...validBody, ownerId: "another-owner" },
    { ...validBody, runId: "r".repeat(201) },
    { ...validBody, operationId: "x".repeat(201) },
    { ...validBody, disposition: "retry-provider" },
  ]) {
    const f = fixture();
    const response = await handleFleetExternalReconciliationRequest(request(body), f.deps);
    assert.equal(response.status, 400);
    assert.match((await bodyOf(response)).error ?? "", /exact saved external operation/);
    assert.equal(f.calls.rateLimit, 0);
    assert.equal(f.calls.sql, 0);
    assert.equal(f.calls.reconcile, 0);
  }
});

test("oversized external reconciliation bodies are rejected before rate limiting or SQL", async () => {
  const f = fixture();
  const response = await handleFleetExternalReconciliationRequest(request({ ...validBody, extra: "x".repeat(2100) }), f.deps);
  assert.equal(response.status, 413);
  assert.match((await bodyOf(response)).error ?? "", /too large/);
  assert.equal(f.calls.rateLimit, 0);
  assert.equal(f.calls.sql, 0);
  assert.equal(f.calls.reconcile, 0);
});

test("rate-limited owner reconciliation uses the external per-owner bucket and does not read SQL", async () => {
  const f = fixture({}, false);
  const response = await handleFleetExternalReconciliationRequest(request(), f.deps);
  assert.equal(response.status, 429);
  assert.match((await bodyOf(response)).error ?? "", /Too many reconciliation/);
  assert.deepEqual(f.seen.rateLimit, { bucket: "fleet_reconcile_external", owner: OWNER, limit: 8 });
  assert.equal(f.calls.sql, 0);
  assert.equal(f.calls.reconcile, 0);
});

test("a reconciliation storage failure stays fenced and is not retried by the route", async () => {
  let attempts = 0;
  const f = fixture({ reconcile: async () => { attempts++; throw new Error("storage unavailable"); } });
  const response = await handleFleetExternalReconciliationRequest(request(), f.deps);
  assert.equal(response.status, 503);
  assert.match((await bodyOf(response)).error ?? "", /remains fenced; no provider call was started/);
  assert.equal(f.calls.sql, 1);
  assert.equal(attempts, 1);
});

test("valid owner reconciliation delegates exactly once and has no provider-call dependency", async () => {
  const syntheticRun = { id: validBody.runId } as unknown as AgentRun;
  const success: ExternalFleetReconciliationResult = { ok: true, run: syntheticRun, message: "Exact external operation reconciled." };
  let delegatedSql: Sql | undefined;
  let delegatedOwner: string | undefined;
  let delegatedInput: { runId: string; operationId: string; disposition: "confirmed_not_sent" | "confirmed_dispatched_no_result" } | undefined;
  let reconciliationCalls = 0;
  const f = fixture({ reconcile: async (sql, owner, input) => {
    reconciliationCalls++;
    delegatedSql = sql;
    delegatedOwner = owner;
    delegatedInput = input;
    return success;
  } });
  assert.deepEqual(Object.keys(f.deps).sort(), ["allowRequest", "authenticate", "getSql", "reconcile"], "route dependencies contain no provider dispatcher");
  const response = await handleFleetExternalReconciliationRequest(request({ ...validBody, disposition: "confirmed_dispatched_no_result" }), f.deps);
  const body = await bodyOf(response);
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.message, success.message);
  assert.equal(f.calls.authenticate, 1);
  assert.equal(f.calls.rateLimit, 1);
  assert.equal(f.calls.sql, 1);
  assert.equal(delegatedSql, f.sql);
  assert.equal(reconciliationCalls, 1);
  assert.equal(delegatedOwner, OWNER);
  assert.deepEqual(delegatedInput, { runId: validBody.runId, operationId: validBody.operationId, disposition: "confirmed_dispatched_no_result" });
});
