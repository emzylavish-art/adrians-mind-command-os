import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  buildDocumentCspHeader,
  createScriptNonceInjector,
  generateCspNonce,
  shouldApplyDocumentNonceCsp,
} from "../security/csp-nonce.ts";
import { applyMigrationSet } from "../../../scripts/migration-runner.mjs";

const root = join(import.meta.dirname, "../../..");

function runInjector(chunks: string[], nonce: string): string {
  const inj = createScriptNonceInjector(nonce);
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const parts: Uint8Array[] = [];
  for (const c of chunks) parts.push(...inj.push(enc.encode(c)));
  parts.push(...inj.flush());
  return parts.map((p) => dec.decode(p, { stream: true })).join("") + dec.decode();
}

describe("Phase 4 CSP nonces & restrictive RLS migration 0049", () => {
  it("generates unique nonces and omits unsafe-inline from script-src (BUG-298)", () => {
    const a = generateCspNonce();
    const b = generateCspNonce();
    assert.notEqual(a, b);
    assert.ok(a.length >= 20);
    const csp = buildDocumentCspHeader(a);
    assert.match(csp, new RegExp(`script-src 'self' 'nonce-${a.replace(/[+/=]/g, "\\$&")}' 'wasm-unsafe-eval'`));
    const scriptDirective = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src ")) ?? "";
    assert.doesNotMatch(scriptDirective, /unsafe-inline/);
    assert.match(csp, /frame-ancestors 'none'/);
  });

  it("injects nonces across chunk-split <script> tags without altering existing nonces or bodies", () => {
    const nonce = "testNonce123==";
    const html = runInjector(
      [
        "<html><head><scr",
        "ipt>const x = '<script>literal</script>';</scr",
        'ipt><script nonce="keepMe" src="/a.js"></script>',
        '<script type="module" src="/b.js"></script></head><body>ok</body></html>',
      ],
      nonce,
    );
    assert.ok(html.includes(`<script nonce="${nonce}">const x = '<script>literal</script>';</script>`));
    assert.ok(html.includes('<script nonce="keepMe" src="/a.js"></script>'));
    assert.ok(html.includes(`<script nonce="${nonce}" type="module" src="/b.js"></script>`));
  });

  it("skips non-HTML, /api/*, and SAMEORIGIN workspace frame HTML paths", () => {
    assert.equal(shouldApplyDocumentNonceCsp("/", "text/html; charset=utf-8"), true);
    assert.equal(shouldApplyDocumentNonceCsp("/build", "text/html"), true);
    assert.equal(shouldApplyDocumentNonceCsp("/api/mind/health", "application/json"), false);
    assert.equal(shouldApplyDocumentNonceCsp("/api/mind/health", "text/html"), false);
    assert.equal(shouldApplyDocumentNonceCsp("/apps/social/index.html", "text/html"), false);
    assert.equal(shouldApplyDocumentNonceCsp("/apps/gpt-wrapper/index.html", "text/html"), false);
    assert.equal(shouldApplyDocumentNonceCsp("/assets/app.js", "application/javascript"), false);
  });

  it("applies all migrations including 0049 in PGlite and creates 59 tenant-isolation policies idempotently (BUG-207)", async () => {
    const migrationsDir = join(root, "migrations");
    const sources: Record<string, string> = {};
    for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
      sources[file] = readFileSync(join(migrationsDir, file), "utf8");
    }
    const db = new PGlite();
    try {
      await applyMigrationSet(db, sources, { postgres: false });
      const res = await db.query<{ tablename: string; policyname: string; qual: string }>(
        "SELECT tablename, policyname, qual FROM pg_policies WHERE schemaname = 'public' AND policyname LIKE '%_tenant_isolation' ORDER BY tablename",
      );
      assert.equal(res.rows.length, 59, `expected 59 tenant policies, got ${res.rows.length}`);
      for (const row of res.rows) {
        assert.match(row.qual ?? "", /mind_rls_actor_id\(\)/);
      }

      // Re-executing 0049 SQL directly must be 100% idempotent.
      await db.exec(sources["0049_restrictive_rls_policies.sql"]!);
      const after = await db.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM pg_policies WHERE schemaname = 'public' AND policyname LIKE '%_tenant_isolation'",
      );
      assert.equal(after.rows[0]?.count, "59");
    } finally {
      await db.close();
    }
  });
});
