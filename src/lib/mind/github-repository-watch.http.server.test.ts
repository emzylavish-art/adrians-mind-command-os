import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { readBearerToken } from "../auth/bearer.ts";
import { sessionErrorStatus } from "../auth/session-resolution.ts";
import { assertSameOrigin } from "./connectors/oauth-csrf.ts";
import { readJsonObjectBody } from "./request-body.ts";
import { decideFetchSite } from "./request-guard.ts";

const source = readFileSync(new URL("./github-repository-watch.http.server.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("github-repository-watch.http.server.ts", source, ts.ScriptTarget.Latest, true);
const fn = ast.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "handleGithubRepositoryWatch");
assert.ok(fn);
const executable = ts.transpileModule(`const MAX_BODY = 180_000;\n${fn.getText(ast)}`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function makeHandler(overrides: Record<string, unknown> = {}) {
  const exported: { handleGithubRepositoryWatch?: (request: Request) => Promise<Response> } = {};
  runInNewContext(executable, {
    exports: exported, Response, Error, URL, Request, Array,
    readBearerToken, sessionErrorStatus, decideFetchSite, assertSameOrigin, readJsonObjectBody,
    requireUserId: async () => "owner-1",
    readHaltState: async () => "off",
    consumeSharedMindRateLimit: async () => ({ ok: true }),
    inspectGithubRepository: async () => ({ ok: true, repository: "octocat/hello-world" }),
    ...overrides,
  });
  return exported.handleGithubRepositoryWatch!;
}

test("handleGithubRepositoryWatch enforces POST, cross-site fetch guard, same-origin, and owner header", async () => {
  let inspectCalls = 0;
  const handler = makeHandler({
    inspectGithubRepository: async () => { inspectCalls++; return { ok: true }; },
  });

  const get = await handler(new Request("https://app.example/api/mind/research-watch", { method: "GET" }));
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("cache-control"), "no-store");
  assert.equal(get.headers.get("x-content-type-options"), "nosniff");

  const crossSite = await handler(new Request("https://app.example/api/mind/research-watch", {
    method: "POST",
    headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
  }));
  assert.equal(crossSite.status, 403);

  const badOrigin = await handler(new Request("https://app.example/api/mind/research-watch", {
    method: "POST",
    headers: { origin: "https://evil.example", "sec-fetch-site": "same-origin" },
  }));
  assert.equal(badOrigin.status, 403);

  const mismatch = await handler(new Request("https://app.example/api/mind/research-watch", {
    method: "POST",
    headers: { origin: "https://app.example", "content-type": "application/json", "x-mind-expected-owner": "other" },
    body: JSON.stringify({ repository: "octocat/hello-world" }),
  }));
  assert.equal(mismatch.status, 403);
  assert.equal(inspectCalls, 0);
});

test("handleGithubRepositoryWatch blocks dot repo traversal, halted owners, and rate-limited requests", async () => {
  let inspectCalls = 0;
  const handler = makeHandler({
    inspectGithubRepository: async () => { inspectCalls++; return { ok: true }; },
  });

  for (const repo of ["octocat/..", "octocat/."]) {
    const res = await handler(new Request("https://app.example/api/mind/research-watch", {
      method: "POST",
      headers: { origin: "https://app.example", "content-type": "application/json", "x-mind-expected-owner": "owner-1" },
      body: JSON.stringify({ repository: repo }),
    }));
    assert.equal(res.status, 400);
  }

  const halted = makeHandler({
    readHaltState: async () => "on",
    inspectGithubRepository: async () => { inspectCalls++; return { ok: true }; },
  });
  assert.equal((await halted(new Request("https://app.example/api/mind/research-watch", {
    method: "POST",
    headers: { origin: "https://app.example", "content-type": "application/json", "x-mind-expected-owner": "owner-1" },
    body: JSON.stringify({ repository: "octocat/hello-world" }),
  }))).status, 423);

  const limited = makeHandler({
    consumeSharedMindRateLimit: async () => ({ ok: false, retryAfterSec: 15 }),
    inspectGithubRepository: async () => { inspectCalls++; return { ok: true }; },
  });
  assert.equal((await limited(new Request("https://app.example/api/mind/research-watch", {
    method: "POST",
    headers: { origin: "https://app.example", "content-type": "application/json", "x-mind-expected-owner": "owner-1" },
    body: JSON.stringify({ repository: "octocat/hello-world" }),
  }))).status, 429);
  assert.equal(inspectCalls, 0);
});
