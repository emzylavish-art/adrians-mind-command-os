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

const source = readFileSync(new URL("./research-http.server.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("research-http.server.ts", source, ts.ScriptTarget.Latest, true);
const fn = ast.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "handleResearchLibrary");
assert.ok(fn);
const executable = ts.transpileModule(fn.getText(ast), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function makeHandler(overrides: Record<string, unknown> = {}) {
  const exported: { handleResearchLibrary?: (request: Request) => Promise<Response> } = {};
  runInNewContext(executable, {
    exports: exported, Response, Error, URL, Request,
    readBearerToken, sessionErrorStatus, decideFetchSite, assertSameOrigin, readJsonObjectBody, withFailureEnvelope,
    requireUserId: async () => "owner-1",
    readResearchReport: async () => null,
    researchVersions: async () => [],
    listResearchReports: async () => ({ reports: [], nextBefore: null }),
    editResearchMetadata: async () => ({ revision: 2 }),
    ...overrides,
  });
  return exported.handleResearchLibrary!;
}

test("handleResearchLibrary blocks cross-site requests and mismatched owner header", async () => {
  const handler = makeHandler();
  const crossSite = await handler(new Request("https://app.example/api/mind/research-reports", {
    method: "PATCH",
    headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
  }));
  assert.equal(crossSite.status, 403);
  assert.equal(crossSite.headers.get("cache-control"), "no-store");
  assert.equal(crossSite.headers.get("x-content-type-options"), "nosniff");

  const mismatch = await handler(new Request("https://app.example/api/mind/research-reports", {
    method: "GET",
    headers: { "x-mind-expected-owner": "other-owner" },
  }));
  assert.equal(mismatch.status, 403);
});

test("handleResearchLibrary enforces 401, 404, same-origin, 405, and 400 on missing reportId", async () => {
  const unauth = makeHandler({
    requireUserId: async () => { throw Object.assign(new Error("Unauthorized"), { status: 401 }); },
  });
  assert.equal((await unauth(new Request("https://app.example/api/mind/research-reports"))).status, 401);

  const handler = makeHandler();
  const missing = await handler(new Request("https://app.example/api/mind/research-reports?id=nope", {
    headers: { "x-mind-expected-owner": "owner-1" },
  }));
  assert.equal(missing.status, 404);

  const badOrigin = await handler(new Request("https://app.example/api/mind/research-reports", {
    method: "PATCH",
    headers: { origin: "https://evil.example", "x-mind-expected-owner": "owner-1" },
  }));
  assert.equal(badOrigin.status, 403);

  const post = await handler(new Request("https://app.example/api/mind/research-reports", {
    method: "POST",
    headers: { origin: "https://app.example", "x-mind-expected-owner": "owner-1" },
  }));
  assert.equal(post.status, 405);

  const badBody = await handler(new Request("https://app.example/api/mind/research-reports", {
    method: "PATCH",
    headers: { origin: "https://app.example", "content-type": "application/json", "x-mind-expected-owner": "owner-1" },
    body: JSON.stringify({ expectedRevision: 1 }),
  }));
  assert.equal(badBody.status, 400);
});
