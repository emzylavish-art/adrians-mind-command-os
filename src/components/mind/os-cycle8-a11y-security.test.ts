import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Cycle 8: all remaining no-store API handlers enforce x-content-type-options: nosniff", () => {
  const files = [
    "src/lib/mind/voice/http.server.ts",
    "src/lib/mind/voice/call.server.ts",
    "src/lib/mind/limits.ts",
    "src/lib/mind/mcp/builtin-server.ts",
    "src/lib/mind/relay.ts",
    "src/lib/mind/kimi/account-workspace.ts",
    "src/lib/mind/kimi/acp.server.ts",
    "src/lib/mind/kimi/hosted-files.server.ts",
    "src/lib/mind/kimi/managed-inference.server.ts",
    "src/lib/mind/kimi/hosted/coding-search-bridge.server.ts",
    "src/lib/mind/provider-response.ts",
    "src/lib/mind/turn-recovery.ts",
  ];
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    assert.match(src, /"x-content-type-options":\s*"nosniff"/, `${file} missing nosniff`);
  }
  const providerResponse = readFileSync("src/lib/mind/provider-response.ts", "utf8");
  assert.equal((providerResponse.match(/"x-content-type-options":\s*"nosniff"/g) ?? []).length, 2);
  const bridge = readFileSync("src/lib/mind/kimi/hosted/coding-search-bridge.server.ts", "utf8");
  assert.match(bridge, /"x-content-type-options":\s*"nosniff"/);
  assert.match(bridge, /const sendJson =/);
  assert.ok((bridge.match(/\bsendJson\(/g) ?? []).length >= 6, "all bridge responses should use sendJson");
});

test("Cycle 8: OS accessibility toggles persist locally and hydrate on mount", () => {
  const events = readFileSync("src/components/mind/os-shell-events.ts", "utf8");
  assert.match(events, /OS_CONTRAST_KEY\s*=\s*"adrian:os-contrast"/);
  assert.match(events, /OS_MOTION_KEY\s*=\s*"adrian:os-motion"/);
  assert.match(events, /export function applyOsContrast\(/);
  assert.match(events, /export function applyOsMotion\(/);
  assert.match(events, /export function hydrateOsAccessibility\(/);

  const palette = readFileSync("src/components/mind/os-command-palette.tsx", "utf8");
  assert.match(palette, /hydrateOsAccessibility\(\)/);
  assert.match(palette, /applyOsContrast\(/);
  assert.match(palette, /applyOsMotion\(/);
  assert.match(palette, /id:\s*"sys-copy-url"/);
  assert.match(palette, /id:\s*"sys-clear-recent"/);
  assert.match(palette, /rawId !== "sys-clear-recent"/);
  assert.match(palette, /Opens Explore directory/);
});

test("Cycle 8: Frontier Observatory links all 11 tabs to WAI-ARIA tabpanels via aria-controls", () => {
  const frontier = readFileSync("src/components/mind/frontier-observatory.tsx", "utf8");
  assert.match(frontier, /aria-controls=\{`frontier-panel-\$\{t\.id\}`\}/);
  const tabs = [
    "signals",
    "graph",
    "blueprint",
    "twin",
    "council",
    "timeline",
    "lab",
    "science",
    "workflows",
    "arena",
    "sovereignty",
  ];
  for (const id of tabs) {
    assert.match(
      frontier,
      new RegExp(`id="frontier-panel-${id}" role="tabpanel" aria-labelledby="frontier-tab-${id}"`),
      `Missing tabpanel linkage for ${id}`,
    );
  }
});
