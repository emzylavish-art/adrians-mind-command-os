import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, it } from "node:test";
import vm from "node:vm";
import { handleBuiltinMcpHttp } from "./mcp/builtin-server.ts";
import { recentGatewayRoutes, routeGatewayRequest } from "./gateway-auto-router.server.ts";

const root = join(import.meta.dirname, "../../..");
const require = createRequire(import.meta.url);

function loadCjs<T>(relPath: string): T {
  const filename = join(root, relPath);
  const source = readFileSync(filename, "utf8");
  const mod = { exports: {} as T };
  const wrapper = vm.runInNewContext(
    `(function(require, module, exports) { ${source}\n})`,
    { process, Buffer, URL, fetch, AbortSignal, setTimeout, clearTimeout, console },
    { filename },
  ) as (req: NodeRequire, m: { exports: T }, e: T) => void;
  wrapper(require, mod, mod.exports);
  return mod.exports;
}

function mockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body = "";
  const res = {
    setHeader(k: string, v: string) { headers[k.toLowerCase()] = v; },
    status(code: number) { statusCode = code; return res; },
    send(payload: string) { body = payload; return res; },
  };
  return { res, get statusCode() { return statusCode; }, get body() { return body; }, headers };
}

type ApiHandler = (req: unknown, res: unknown) => Promise<void>;

describe("Phase 1 security regressions", () => {
  it("gpt-wrapper guard.js enforces timing-safe bearer auth, blocks SSRF hosts, and blocks disallowed paths (BUG-266)", async () => {
    const guard = loadCjs<ApiHandler>("public/apps/gpt-wrapper/api/guard.js");
    const prevEnv = { ...process.env };
    const token = "valid-test-token-123";
    process.env.BRIDGE_API_KEY_SHA256 = createHash("sha256").update(token).digest("hex");
    process.env.BRIDGE_INTERNAL_SECRET = "internal-secret";
    try {
      // Missing / wrong key
      process.env.BRIDGE_UPSTREAM = "https://bridge.example.com";
      const badKey = mockRes();
      await guard({ method: "GET", headers: { authorization: "Bearer wrong" }, query: { path: "/health" } }, badKey.res);
      assert.equal(badKey.statusCode, 401);

      // Private / metadata SSRF host blocked
      for (const upstream of ["http://127.0.0.1:8000", "http://169.254.169.254", "http://10.0.0.1"]) {
        process.env.BRIDGE_UPSTREAM = upstream;
        const ssrf = mockRes();
        await guard({ method: "GET", headers: { authorization: `Bearer ${token}` }, query: { path: "/health" } }, ssrf.res);
        assert.equal(ssrf.statusCode, 503, upstream);
      }

      // Disallowed / traversal paths blocked
      process.env.BRIDGE_UPSTREAM = "https://bridge.example.com";
      for (const path of ["/v1/debug/break", "/../secret", "//evil.example/health", "/health\nX-Inject: 1"]) {
        const badPath = mockRes();
        await guard({ method: "GET", headers: { authorization: `Bearer ${token}` }, query: { path } }, badPath.res);
        assert.equal(badPath.statusCode, 400, path);
      }
    } finally {
      process.env = prevEnv;
    }
  });

  it("gpt-wrapper telegram.js requires bearer auth and rejects non-GET methods (BUG-267)", async () => {
    const telegram = loadCjs<ApiHandler>("public/apps/gpt-wrapper/api/telegram.js");
    const prevEnv = { ...process.env };
    const token = "valid-tg-token";
    process.env.BRIDGE_API_KEY_SHA256 = createHash("sha256").update(token).digest("hex");
    try {
      const unauth = mockRes();
      await telegram({ method: "GET", headers: {} }, unauth.res);
      assert.equal(unauth.statusCode, 401);

      const post = mockRes();
      await telegram({ method: "POST", headers: { authorization: `Bearer ${token}` } }, post.res);
      assert.equal(post.statusCode, 405);
    } finally {
      process.env = prevEnv;
    }
  });

  it("public gpt-wrapper HTML omits owner PII, secret names, internal scripts, and CDN tarballs (BUG-105)", () => {
    const html = readFileSync(join(root, "public/apps/gpt-wrapper/index.html"), "utf8");
    const forbidden = [
      /Owner:\s*Adrian/i,
      /GPT_BRIDGE_INTERNAL_SECRET/i,
      /Bearer local/i,
      /make night-check/i,
      /dashboard_audit\.py/i,
      /python -m gpt_bridge/i,
      /manuscdn\.com/i,
      /kXDaTUKfPmRwYMcr/i,
      /127\.0\.0\.1:8000\/v1\/debug\/break/i,
    ];
    for (const pattern of forbidden) {
      assert.doesNotMatch(html, pattern);
    }
  });

  it("migration 0048 enables RLS on every mind_* table missing RLS and adds composite indexes (BUG-207, BUG-209)", () => {
    const migrationsDir = join(root, "migrations");
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
    const tables = new Set<string>();
    const rls = new Set<string>();
    for (const file of files) {
      const txt = readFileSync(join(migrationsDir, file), "utf8");
      for (const m of txt.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?"?(mind_[a-z0-9_]+)"?/gi)) {
        tables.add(m[1]!.toLowerCase());
      }
      for (const m of txt.matchAll(/ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?"?(mind_[a-z0-9_]+)"?\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/gi)) {
        rls.add(m[1]!.toLowerCase());
      }
    }
    const missing = [...tables].filter((t) => !rls.has(t));
    assert.deepEqual(missing, []);
    const m0048 = readFileSync(join(migrationsDir, "0048_rls_and_indexes.sql"), "utf8");
    assert.match(m0048, /mind_mcp_call_approvals\s*\(owner_id,\s*expires_at\)/i);
    assert.match(m0048, /mind_oauth_pending\s*\(owner_id,\s*expires_at\)/i);
  });

  it("gateway route history filters by ownerId when requested (BUG-198)", async () => {
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "ok" } }] }) }) as unknown as Response;
    const env = { GEMINI_API_KEY: "test-key-123" };
    await routeGatewayRequest({ ownerId: "owner-alpha", text: "hello alpha" }, { fetchImpl, env });
    await routeGatewayRequest({ ownerId: "owner-beta", text: "hello beta" }, { fetchImpl, env });
    const alpha = recentGatewayRoutes("owner-alpha");
    const beta = recentGatewayRoutes("owner-beta");
    assert.ok(alpha.length >= 1);
    assert.ok(beta.length >= 1);
    assert.ok(alpha.every((r) => r.ownerId === "owner-alpha"));
    assert.ok(beta.every((r) => r.ownerId === "owner-beta"));
  });

  it("builtin MCP server refuses pglite_query on hosted multi-tenant Postgres (BUG-162)", async () => {
    const prevAllow = process.env.ALLOW_HOSTED_SQL_MCP;
    delete process.env.ALLOW_HOSTED_SQL_MCP;
    let queries = 0;
    try {
      const response = await handleBuiltinMcpHttp(
        new Request("http://127.0.0.1/api/mind/mcp/builtin", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "pglite_query", arguments: { sql: "SELECT 1" } },
          }),
        }),
        {
          authenticate: async () => "owner-1",
          isHalted: async () => false,
          getSql: async () => ({
            engine: "postgres",
            query: async () => { queries += 1; return [{ n: 1 }]; },
          }),
        },
      );
      const payload = (await response.json()) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
      assert.equal(payload.result?.isError, true);
      assert.match(payload.result?.content?.[0]?.text ?? "", /disabled on hosted/i);
      assert.equal(queries, 0);
    } finally {
      if (prevAllow === undefined) delete process.env.ALLOW_HOSTED_SQL_MCP;
      else process.env.ALLOW_HOSTED_SQL_MCP = prevAllow;
    }
  });

  it("ComposerQueue resets edit and restoreError when scopeToken changes (BUG-156)", () => {
    const src = readFileSync(join(root, "src/components/mind/composer-queue.tsx"), "utf8");
    assert.match(src, /useEffect\(\(\)\s*=>\s*\{[^}]*setEdit\(null\)[^}]*setRestoreError\(null\)[^}]*\},\s*\[scopeToken\]\)/);
  });

  it("api/$.ts catch-all route returns JSON 404 for unknown API paths (BUG-87, BUG-299)", () => {
    const src = readFileSync(join(root, "src/routes/api/$.ts"), "utf8");
    assert.match(src, /createFileRoute\("\/api\/\$"\)/);
    assert.match(src, /API route not found\./);
    assert.match(src, /status:\s*404/);
  });
});
