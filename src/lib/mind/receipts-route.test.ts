import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import ts from "typescript";

class UnauthorizedError extends Error {
  constructor() {
    super("Unauthorized");
    this.name = "UnauthorizedError";
  }
}

function fixture(options: {
  requireUserId?: (bearer?: string) => Promise<string>;
  origin?: { ok: boolean; error?: string };
} = {}) {
  let authCalls = 0;
  let listCalls = 0;
  let recordCalls = 0;
  let listedOwner = "";
  const requireUserId = options.requireUserId ?? (async () => "owner-a");
  const module = { exports: {} as Record<string, any> };
  const path = new URL("../../routes/api/mind/receipts.ts", import.meta.url);
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    fileName: path.pathname,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name: string) => {
      if (name === "@tanstack/react-router") return { createFileRoute: () => (definition: unknown) => definition };
      if (name === "../../../lib/auth/verify.server.ts") {
        return {
          UnauthorizedError,
          requireUserId: async (bearer?: string) => { authCalls++; return requireUserId(bearer); },
        };
      }
      if (name === "../../../lib/mind/connectors/oauth-csrf.ts") {
        return { assertSameOrigin: () => options.origin ?? { ok: true } };
      }
      if (name === "../../../lib/mind/receipts.server.ts") {
        return {
          listReceipts: async (ownerId: string) => { listCalls++; listedOwner = ownerId; return [{ id: "receipt-1" }]; },
          recordReceipt: async (ownerId: string, receipt: unknown) => { recordCalls++; return { ownerId, receipt }; },
        };
      }
      throw new Error("Unexpected dependency: " + name);
    },
    Request,
    Response,
    Headers,
    URL,
    console,
  });
  return {
    route: module.exports.Route,
    counts: () => ({ authCalls, listCalls, recordCalls, listedOwner }),
  };
}

function request(body = { operation: "list" }) {
  return new Request("https://fixture.test/api/mind/receipts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("receipts route returns a structured 401 for an explicit unauthenticated session without reading or writing receipts", async () => {
  const f = fixture({ requireUserId: async () => { throw new UnauthorizedError(); } });
  const response = await f.route.server.handlers.POST({ request: request() });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { ok: false, error: "Sign in is required." });
  assert.deepEqual(f.counts(), { authCalls: 1, listCalls: 0, recordCalls: 0, listedOwner: "" });
});

test("receipts route rejects cross-origin requests before authentication or receipt access", async () => {
  const f = fixture({ origin: { ok: false, error: "Cross-site request blocked." } });
  const response = await f.route.server.handlers.POST({ request: request() });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { ok: false, error: "Cross-site request blocked." });
  assert.deepEqual(f.counts(), { authCalls: 0, listCalls: 0, recordCalls: 0, listedOwner: "" });
});

test("receipts route preserves unexpected authentication failures as server errors", async () => {
  const f = fixture({ requireUserId: async () => { throw new Error("Session database unavailable"); } });
  await assert.rejects(() => f.route.server.handlers.POST({ request: request() }), /Session database unavailable/);
  assert.deepEqual(f.counts(), { authCalls: 1, listCalls: 0, recordCalls: 0, listedOwner: "" });
});

test("receipts route lists only the authenticated owner's receipts", async () => {
  const f = fixture({ requireUserId: async () => "owner-a" });
  const response = await f.route.server.handlers.POST({ request: request() });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, receipts: [{ id: "receipt-1" }] });
  assert.deepEqual(f.counts(), { authCalls: 1, listCalls: 1, recordCalls: 0, listedOwner: "owner-a" });
});
