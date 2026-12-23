import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "@/lib/db.ts";
import type { AgentRun } from "@/lib/mind/fleet.ts";
import type { FleetModelReconciliationResult } from "@/lib/mind/fleet-model.server.ts";
import type { FleetModelReconciliationRouteDependencies } from "./reconcile-model.ts";
import { handleFleetModelReconciliationRequest } from "./reconcile-model.ts";

const OWNER = "owner-route-fixture";
const ENDPOINT = "https://app.example/api/mind/fleet/reconcile-model";
const validBody = {
  confirm: "reconcile-model-outcome",
  runId: "run-exact-1",
  operationId: "fleet:exact-operation-1",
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
  overrides: Partial<FleetModelReconciliationRouteDependencies> = {},
  rateLimitDecision = true,
) {
  const calls = { authenticate: 0, rateLimit: 0, sql: 0, reconcile: 0 };
  const seen: {
    owner?: string;
    input?: {
      runId: string;
      operationId: string;
      disposition: "confirmed_not_sent" | "confirmed_dispatched_no_result";
    };
    rateLimit?: { bucket: string; owner: string; limit: number };
  } = {};
  const sql = {} as Sql;
  const deps: FleetModelReconciliationRouteDependencies = {
    authenticate: async () => {
      calls.authenticate++;
      return OWNER;
    },
    getSql: async () => {
      calls.sql++;
      return sql;
    },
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
  return (await response.json()) as {
    ok?: boolean;
    error?: string;
    message?: string;
    run?: unknown;
  };
}

test("cross-origin reconciliation is blocked before auth, rate limit, SQL, or core reconciliation", async () => {
  const f = fixture();
  const response = await handleFleetModelReconciliationRequest(
    request(validBody, { origin: "https://attacker.example", "sec-fetch-site": "cross-site" }),
    f.deps,
  );
  assert.equal(response.status, 403);
  assert.match((await bodyOf(response)).error ?? "", /Cross-origin/);
  assert.deepEqual(f.calls, { authenticate: 0, rateLimit: 0, sql: 0, reconcile: 0 });
});

test("owner reconciliation preserves the authenticated session failure status mapping", async () => {
  for (const scenario of [
    {
      error: Object.assign(new Error("Unauthorized"), { status: 401 }),
      status: 401,
      message: /Sign in is required/,
    },
    {
      error: Object.assign(new Error("Session unavailable"), { status: 503 }),
      status: 503,
      message: /could not verify your session/,
    },
  ]) {
    let authenticationAttempts = 0;
    const f = fixture({
      authenticate: async () => {
        authenticationAttempts++;
        throw scenario.error;
      },
    });
    const response = await handleFleetModelReconciliationRequest(request(), f.deps);
    assert.equal(response.status, scenario.status);
    assert.match((await bodyOf(response)).error ?? "", scenario.message);
    assert.equal(authenticationAttempts, 1);
    assert.equal(f.calls.rateLimit, 0);
    assert.equal(f.calls.sql, 0);
    assert.equal(f.calls.reconcile, 0);
  }
});

test("invalid confirmation, cross-owner identity, and malformed operation input fail before SQL", async () => {
  for (const body of [
    { ...validBody, confirm: "" },
    { ...validBody, ownerId: "another-owner" },
    { ...validBody, runId: "r".repeat(201) },
    { ...validBody, operationId: "x".repeat(241) },
    { ...validBody, disposition: "retry-provider" },
  ]) {
    const f = fixture();
    const response = await handleFleetModelReconciliationRequest(request(body), f.deps);
    assert.equal(response.status, 400);
    assert.match((await bodyOf(response)).error ?? "", /exact saved model operation/);
    assert.equal(f.calls.authenticate, 1);
    assert.equal(f.calls.rateLimit, 0);
    assert.equal(f.calls.sql, 0);
    assert.equal(f.calls.reconcile, 0);
  }
});

test("oversized reconciliation bodies are rejected before rate limiting or SQL", async () => {
  const f = fixture();
  const oversized = request({ ...validBody, extra: "x".repeat(2100) });
  const response = await handleFleetModelReconciliationRequest(oversized, f.deps);
  assert.equal(response.status, 413);
  assert.match((await bodyOf(response)).error ?? "", /too large/);
  assert.equal(f.calls.authenticate, 1);
  assert.equal(f.calls.rateLimit, 0);
  assert.equal(f.calls.sql, 0);
  assert.equal(f.calls.reconcile, 0);
});

test("rate-limited owner reconciliation uses the per-owner bucket and does not read SQL", async () => {
  const f = fixture({}, false);
  const response = await handleFleetModelReconciliationRequest(request(), f.deps);
  assert.equal(response.status, 429);
  assert.match((await bodyOf(response)).error ?? "", /Too many reconciliation/);
  assert.equal(f.calls.authenticate, 1);
  assert.equal(f.calls.rateLimit, 1);
  assert.deepEqual(f.seen.rateLimit, { bucket: "fleet_reconcile_model", owner: OWNER, limit: 8 });
  assert.equal(f.calls.sql, 0);
  assert.equal(f.calls.reconcile, 0);
});

test("a reconciliation failure stays fenced and is not retried by the route", async () => {
  let reconciliationAttempts = 0;
  const f = fixture({
    reconcile: async () => {
      reconciliationAttempts++;
      throw new Error("durable state unavailable");
    },
  });
  const response = await handleFleetModelReconciliationRequest(request(), f.deps);
  assert.equal(response.status, 503);
  assert.match(
    (await bodyOf(response)).error ?? "",
    /remains fenced; no provider call was started/,
  );
  assert.equal(f.calls.authenticate, 1);
  assert.equal(f.calls.rateLimit, 1);
  assert.equal(f.calls.sql, 1);
  assert.equal(reconciliationAttempts, 1);
});

test("valid owner reconciliation delegates exactly the reviewed operation once and has no provider-call dependency", async () => {
  const syntheticRun = { id: validBody.runId } as unknown as AgentRun;
  const success: FleetModelReconciliationResult = {
    ok: true,
    run: syntheticRun,
    message: "Exact operation reconciled.",
  };
  let reconcileCalls = 0;
  let delegatedSql: Sql | undefined;
  const seen: {
    owner?: string;
    input?: {
      runId: string;
      operationId: string;
      disposition: "confirmed_not_sent" | "confirmed_dispatched_no_result";
    };
  } = {};
  const f = fixture({
    reconcile: async (sql, owner, input) => {
      reconcileCalls++;
      delegatedSql = sql;
      seen.owner = owner;
      seen.input = input;
      return success;
    },
  });
  assert.deepEqual(
    Object.keys(f.deps).sort(),
    ["allowRequest", "authenticate", "getSql", "reconcile"],
    "the route dependency surface has no provider dispatcher",
  );
  const response = await handleFleetModelReconciliationRequest(request(), f.deps);
  const body = await bodyOf(response);
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.message, success.message);
  assert.equal(f.calls.authenticate, 1);
  assert.equal(f.calls.rateLimit, 1);
  assert.deepEqual(f.seen.rateLimit, { bucket: "fleet_reconcile_model", owner: OWNER, limit: 8 });
  assert.equal(f.calls.sql, 1);
  assert.equal(delegatedSql, f.sql);
  assert.equal(reconcileCalls, 1);
  assert.equal(seen.owner, OWNER);
  assert.deepEqual(seen.input, {
    runId: validBody.runId,
    operationId: validBody.operationId,
    disposition: validBody.disposition,
  });
});
