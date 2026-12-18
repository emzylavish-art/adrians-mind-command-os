/**
 * GET /api/mind/mcp/servers?view=saved without a durable database.
 *
 * Regression: the handler passed db=null into listConnectedMcp, which throws
 * NO_DB by contract; mcpPublicException then mapped that to a generic 500 and
 * every fresh local install showed an error board where there is simply
 * nothing saved yet. The read must degrade to an empty list (registry view
 * already does) while the anonymous 401 contract and health's 503 diagnostic
 * stay intact.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { mcpPublicException } from "./mcp/call-contract.ts";

/** Same vm-transpile harness as c5-provider-recovery.test.ts. */
function compile(path: URL, imports: Record<string, unknown>) {
  const module = { exports: {} as Record<string, any> };
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    fileName: path.pathname,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name: string) => {
      if (!(name in imports)) throw new Error(`Unexpected dependency ${name}`);
      return imports[name];
    },
    URL,
    AbortSignal,
    Headers,
    Request,
    Response,
    console,
  });
  return module.exports;
}

type HandlerDeps = {
  databaseConfigured: boolean;
  requireUserId?: () => Promise<string>;
  listConnectedMcpCalls?: unknown[][];
};

function routeWith(deps: HandlerDeps) {
  const listConnectedMcpCalls = deps.listConnectedMcpCalls ?? [];
  const route = compile(new URL("../../routes/api/mind/mcp/servers.ts", import.meta.url), {
    "@tanstack/react-router": { createFileRoute: () => (definition: unknown) => definition },
    "@/lib/auth/bearer": { readBearerToken: () => undefined },
    "@/lib/db": { getSql: async () => { throw new Error("getSql must not run when the database is unconfigured"); } },
    "@/lib/auth/verify.server": {
      requireUserId:
        deps.requireUserId ?? (async () => "fixture-owner"),
      UnauthorizedError: class extends Error {},
    },
    "@/lib/mind/connectors/oauth-csrf": { assertSameOrigin: () => ({ ok: true }) },
    "@/lib/mind/mcp/call-contract": { mcpPublicException },
    "@/lib/mind/mcp/registry": {
      listRegistryServers: async () => [],
      registerExternalServer: async () => { throw new Error("not under test"); },
      removeRegistryServer: async () => { throw new Error("not under test"); },
      setServerEnabled: async () => { throw new Error("not under test"); },
    },
    "@/lib/mind/request-body": { readJsonObjectBody: async () => { throw new Error("not under test"); } },
    "@/lib/mind/mcp/registry-store": { databaseConfigured: () => deps.databaseConfigured },
    "@/lib/mind/connected-mcp.server": {
      listConnectedMcp: async (db: unknown, userId: string) => {
        listConnectedMcpCalls.push([db, userId]);
        if (!db) throw new Error("No durable database is configured (DATABASE_URL or POSTGRES_URL). Nothing was saved or called.");
        return [];
      },
    },
  }).Route;
  return { route, listConnectedMcpCalls };
}

function get(route: any, url: string) {
  return route.server.handlers.GET({ request: new Request(url) });
}

describe("GET /api/mind/mcp/servers?view=saved without a database", () => {
  it("reads an empty list instead of throwing NO_DB into the 500 mapper", async () => {
    const { route, listConnectedMcpCalls } = routeWith({ databaseConfigured: false });
    const response = await get(route, "https://fixture.test/api/mind/mcp/servers?view=saved");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, servers: [] });
    assert.equal(listConnectedMcpCalls.length, 0, "the no-database read must not reach listConnectedMcp");
  });

  it("keeps the anonymous 401 contract before any list logic", async () => {
    const { route } = routeWith({
      databaseConfigured: false,
      requireUserId: async () => {
        throw new Error("Unauthorized");
      },
    });
    const response = await get(route, "https://fixture.test/api/mind/mcp/servers?view=saved");
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { ok: false, error: "Sign in is required." });
  });

  it("keeps the registry view serving its built-in list without a database", async () => {
    const { route } = routeWith({ databaseConfigured: false });
    const response = await get(route, "https://fixture.test/api/mind/mcp/servers?view=registry");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.ok(Array.isArray(body.servers));
  });
});
