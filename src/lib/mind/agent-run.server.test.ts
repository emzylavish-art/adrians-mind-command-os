import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { readBearerToken } from "../auth/bearer.ts";
import { sessionErrorStatus } from "../auth/session-resolution.ts";
import { parseModelTierField, readJsonObjectBody } from "./request-body.ts";
import { decideRequestIsolation } from "./request-guard.ts";

const source = readFileSync(new URL("./agent-run.server.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("agent-run.server.ts", source, ts.ScriptTarget.Latest, true);
const jsonFn = ast.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "json");
const handlerFn = ast.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "handleAgentRun");
assert.ok(jsonFn && handlerFn);
const executable = ts.transpileModule(`const MAX_BODY = 2_500_000;\n${jsonFn.getText(ast)}\n${handlerFn.getText(ast)}`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function makeHandler(overrides: Record<string, unknown> = {}) {
  const exported: { handleAgentRun?: (request: Request) => Promise<Response> } = {};
  runInNewContext(executable, {
    exports: exported, Response, Error, Request, Array, Object, String, Number,
    readBearerToken, sessionErrorStatus, decideRequestIsolation, readJsonObjectBody, parseModelTierField,
    requireUserId: async () => "owner-1",
    parseCustomProviderChoice: () => ({ ok: false, error: "Invalid custom provider." }),
    nativeReadRequest: () => null,
    savedReadIntent: () => null,
    consumeSharedMindRateLimit: async () => ({ ok: true }),
    require: () => ({ haltIsOn: async () => false }),
    ...overrides,
  });
  return exported.handleAgentRun!;
}

test("handleAgentRun enforces POST, cross-site guard, 401, expectedOwnerId mismatch, and free-only restriction", async () => {
  const handler = makeHandler();
  const r405 = await handler(new Request("https://app.example/api/mind/agent", { method: "GET" }));
  assert.equal(r405.status, 405);
  assert.equal(r405.headers.get("cache-control"), "no-store");
  assert.equal(r405.headers.get("x-content-type-options"), "nosniff");

  const r403 = await handler(new Request("https://app.example/api/mind/agent", {
    method: "POST",
    headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
  }));
  assert.equal(r403.status, 403);

  const r403OriginOnly = await handler(new Request("https://app.example/api/mind/agent", {
    method: "POST",
    headers: { origin: "https://evil.example" },
  }));
  assert.equal(r403OriginOnly.status, 403);

  const unauth = makeHandler({
    requireUserId: async () => { throw Object.assign(new Error("Unauthorized"), { status: 401 }); },
  });
  assert.equal((await unauth(new Request("https://app.example/api/mind/agent", { method: "POST" }))).status, 401);

  const ownerMismatch = await handler(new Request("https://app.example/api/mind/agent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ goal: "hi", expectedOwnerId: "other-owner" }),
  }));
  assert.equal(ownerMismatch.status, 409);

  const groqServerKey = await handler(new Request("https://app.example/api/mind/agent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ goal: "hi", provider: "groq" }),
  }));
  assert.equal(groqServerKey.status, 403);

  const freeOnly = await handler(new Request("https://app.example/api/mind/agent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ goal: "hi", provider: "grok", freeOnly: true }),
  }));
  assert.equal(freeOnly.status, 403);

  const conflictingSkillProvider = await handler(new Request("https://app.example/api/mind/agent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ goal: "Review this research task", skillId: "tavily-search", provider: "grok" }),
  }));
  assert.equal(conflictingSkillProvider.status, 400);
  assert.equal((await conflictingSkillProvider.json() as { dispatched?: boolean }).dispatched, false);
});
