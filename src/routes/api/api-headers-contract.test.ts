import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

test("Cycle 9: every direct Response/Response.json route handler under src/routes/api sets no-store + nosniff", () => {
  // Intentionally exempt: public desktop update manifest uses explicit CORS headers.
  const exempt = new Set(["src/routes/api/mind/desktop-update.ts"]);
  const files = collectTsFiles("src/routes/api").filter((f) => !exempt.has(f));
  let checked = 0;
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    if (!/\b(new Response|Response\.json)\s*\(/.test(src)) continue;
    checked += 1;
    assert.match(src, /no-store/i, `${file} must set cache-control: no-store`);
    assert.match(src, /x-content-type-options"?\s*:\s*"nosniff"/i, `${file} must set x-content-type-options: nosniff`);
  }
  assert.ok(checked >= 25, `Expected to audit at least 25 API route files, audited ${checked}`);
});
