import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const SCAN_ROOTS = ["src/lib", "src/routes", "desktop"];
const EXTS = new Set([".ts", ".tsx", ".mjs", ".cjs"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === "build") continue;
    const full = path.join(dir, entry);
    if (full.includes(`${path.sep}dashboard${path.sep}`)) continue;
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full, out);
      continue;
    }
    if (!EXTS.has(path.extname(entry)) || entry.includes(".test.")) continue;
    out.push(full);
  }
  return out;
}

test("every credentialed outbound fetch() explicitly disables automatic redirects", () => {
  const violations: string[] = [];
  for (const root of SCAN_ROOTS) {
    for (const file of walk(root)) {
      const lines = readFileSync(file, "utf8").split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const trimmed = line.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
        if (!/\b(?:fetch|fetchImpl|input\.fetch|deps\.fetch)\s*\(/.test(line)) continue;
        const ctx = lines.slice(i, i + 10).join(" ");
        if (ctx.includes("redirect:") || ctx.includes("`/api/") || ctx.includes('"/api/') || ctx.includes("'/api/")) {
          continue;
        }
        if (
          ctx.includes("authorization") ||
          ctx.includes("Authorization") ||
          ctx.includes("Bearer") ||
          ctx.includes("apikey")
        ) {
          violations.push(`${file.replaceAll("\\", "/")}:${i + 1}: ${trimmed.slice(0, 120)}`);
        }
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Credentialed fetch() calls must set redirect: "error" or "manual":\n${violations.join("\n")}`,
  );
});
