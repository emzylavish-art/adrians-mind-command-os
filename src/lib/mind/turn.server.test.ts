import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { readBearerToken } from "../auth/bearer.ts";
import { sessionErrorStatus } from "../auth/session-resolution.ts";
import { readJsonObjectBody } from "./request-body.ts";
import { decideRequestIsolation } from "./request-guard.ts";
import { turnErrorCode } from "./turn-error.ts";

const source = readFileSync(new URL("./turn.server.ts", import.meta.url), "utf8");

test("turn.server.ts checks openrouter.ai host before treating :free suffix as zero-spend", () => {
  assert.match(source, /valid\.host === "openrouter\.ai" && isOpenRouterFreeModel\(selected\.model\)/);
  assert.doesNotMatch(source, /const isFree = selected\.model\.endsWith\(":free"\)/);
  assert.match(source, /id === "nemotron" \|\| \(id === "openrouter" && isOpenRouterFreeModel\(selected\.model\)\)/);
});

test("handleMindTurn rejects unsupported methods, cross-site requests, and unauthenticated callers", async () => {
  const ast = ts.createSourceFile("turn.server.ts", source, ts.ScriptTarget.Latest, true);
  const jsonFn = ast.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "json");
  const handlerFn = ast.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "handleMindTurn");
  assert.ok(jsonFn && handlerFn);
  const executable = ts.transpileModule(`const MAX_BODY = 2_500_000;\n${jsonFn.getText(ast)}\n${handlerFn.getText(ast)}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;

  const exported: { handleMindTurn?: (request: Request) => Promise<Response> } = {};
  runInNewContext(executable, {
    exports: exported, Response, Error, Request, URL, Date, crypto,
    readBearerToken, sessionErrorStatus, decideRequestIsolation, readJsonObjectBody, turnErrorCode,
    requireUserId: async () => { throw new Error("Unauthorized"); },
  });

  const r405 = await exported.handleMindTurn!(new Request("https://app.example/api/mind/turn", { method: "DELETE" }));
  assert.equal(r405.status, 405);
  assert.equal(r405.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r405.headers.get("cache-control"), "no-store");

  const r403 = await exported.handleMindTurn!(new Request("https://app.example/api/mind/turn", {
    method: "POST",
    headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
  }));
  assert.equal(r403.status, 403);

  const r403OriginOnly = await exported.handleMindTurn!(new Request("https://app.example/api/mind/turn", {
    method: "POST",
    headers: { origin: "https://evil.example" },
  }));
  assert.equal(r403OriginOnly.status, 403);

  const r401 = await exported.handleMindTurn!(new Request("https://app.example/api/mind/turn", { method: "POST" }));
  assert.equal(r401.status, 401);
});
