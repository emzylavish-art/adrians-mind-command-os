import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { readBearerToken } from "../auth/bearer.ts";
import { sessionErrorStatus } from "../auth/session-resolution.ts";
import { assertSameOrigin } from "./connectors/oauth-csrf.ts";
import { withFailureEnvelope } from "./failure-envelope.ts";
import { readJsonObjectBody } from "./request-body.ts";
import { decideFetchSite } from "./request-guard.ts";

const source = readFileSync(new URL("./resource-http.server.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("resource-http.server.ts", source, ts.ScriptTarget.Latest, true);
const fn = ast.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "handleResourcePolicy");
assert.ok(fn);
const executable = ts.transpileModule(fn.getText(ast), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function makeHandler(overrides: Record<string, unknown> = {}) {
  const exported: { handleResourcePolicy?: (request: Request) => Promise<Response> } = {};
  runInNewContext(executable, {
    exports: exported, Response, Error, URL, Request,
    readBearerToken, sessionErrorStatus, decideFetchSite, assertSameOrigin, readJsonObjectBody, withFailureEnvelope,
    requireUserId: async () => "owner-1",
    getResourcePolicy: async () => ({ policy: {}, revision: 1 }),
    getResourcePolicyDailyUsage: async () => ({ day: "2026-12-15", calls: 0, tokens: "0", reservedUsdMicros: "0", calculatedUsdMicros: "0", active: 0 }),
    resourceLedgerPage: async () => ({ operations: [], nextCursor: null, hasMore: false }),
    saveResourcePolicy: async () => 2,
    ...overrides,
  });
  return exported.handleResourcePolicy!;
}

test("handleResourcePolicy blocks cross-site requests with no-store and nosniff", async () => {
  const handler = makeHandler();
  const res = await handler(new Request("https://app.example/api/mind/resource", {
    method: "PUT",
    headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
  }));
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.match((await res.json() as { error: string }).error, /Cross-site/i);
});

test("handleResourcePolicy returns 401 when unauthenticated, 405 on POST, and 403 on bad origin PUT", async () => {
  const unauth = makeHandler({
    requireUserId: async () => { throw Object.assign(new Error("Unauthorized"), { status: 401 }); },
  });
  const r401 = await unauth(new Request("https://app.example/api/mind/resource", { method: "GET" }));
  assert.equal(r401.status, 401);
  assert.equal(r401.headers.get("cache-control"), "no-store");

  const handler = makeHandler();
  const r405 = await handler(new Request("https://app.example/api/mind/resource", { method: "POST" }));
  assert.equal(r405.status, 405);

  const r403 = await handler(new Request("https://app.example/api/mind/resource", {
    method: "PUT",
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    body: JSON.stringify({ policy: {}, expectedRevision: 1 }),
  }));
  assert.equal(r403.status, 403);

  const r200 = await handler(new Request("https://app.example/api/mind/resource", { method: "GET" }));
  assert.equal(r200.status, 200);
  const body = await r200.json() as { ok: boolean; monetaryEvidence: string; operations: unknown[]; hasMore: boolean; nextCursor: string | null; usage: { day: string; calls: number } };
  assert.equal(body.ok, true);
  assert.match(body.monetaryEvidence, /not a verified billing statement/i);
  assert.deepEqual(body.operations, []);
  assert.equal(body.hasMore, false);
  assert.equal(body.nextCursor, null);
  assert.equal(body.usage.day, "2026-12-15");
  assert.equal(body.usage.calls, 0);
});

test("handleResourcePolicy passes the opaque ledger cursor and returns the next-page state", async () => {
  let requestedOwner = "";
  let requestedCursor: string | undefined;
  const handler = makeHandler({
    resourceLedgerPage: async (owner: string, before?: string) => {
      requestedOwner = owner;
      requestedCursor = before;
      return { operations: [{ operation_id: "older-op" }], nextCursor: "2026-01-01T00:00:00.000Z|older-op", hasMore: true };
    },
  });
  const cursor = "2026-02-01T00:00:00.000Z|current-op";
  const response = await handler(new Request(`https://app.example/api/mind/resources?before=${encodeURIComponent(cursor)}`));
  const body = await response.json() as { operations: Array<{ operation_id: string }>; nextCursor: string; hasMore: boolean };
  assert.equal(response.status, 200);
  assert.equal(requestedOwner, "owner-1");
  assert.equal(requestedCursor, cursor);
  assert.deepEqual(body.operations.map((row) => row.operation_id), ["older-op"]);
  assert.equal(body.nextCursor, "2026-01-01T00:00:00.000Z|older-op");
  assert.equal(body.hasMore, true);
});

test("handleResourcePolicy reports a malformed page cursor as a client error", async () => {
  const handler = makeHandler({
    resourceLedgerPage: async () => { throw new Error("Invalid resource ledger cursor."); },
  });
  const response = await handler(new Request("https://app.example/api/mind/resources?before=malformed"));
  assert.equal(response.status, 400);
  assert.match((await response.json() as { error: string }).error, /Invalid resource ledger cursor/);
});
