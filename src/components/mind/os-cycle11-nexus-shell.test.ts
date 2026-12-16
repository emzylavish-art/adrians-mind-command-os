import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Cycle 11: OsShellRail exposes keyboard shortcuts '?' dialog and rail trigger", () => {
  const rail = readFileSync("src/components/mind/os-shell-rail.tsx", "utf8");
  assert.match(rail, /data-testid="os-rail-shortcuts"/);
  assert.match(rail, /data-testid="os-shortcuts-modal"/);
  assert.match(rail, /e\.key === "\?"/);
  assert.match(rail, /e\.key === "Escape"/);
  assert.match(rail, /role="dialog"/);
});

test("Cycle 11: Nexus Causal & Inspector drawers support Escape close, JSON export & Spine link", () => {
  const causal = readFileSync("src/components/mind/dashboard-3d/nexus-causal-drawer.tsx", "utf8");
  assert.match(causal, /if \(e\.key === "Escape"\) onClose\(\)/);
  assert.match(causal, /adrians-mind-causal-replay\/v1/);
  assert.match(causal, /data-testid="causal-export-json"/);
  assert.match(causal, /adrian:frontier-jump-tab", "science"/);

  const inspector = readFileSync("src/components/mind/dashboard-3d/nexus-inspector-drawer.tsx", "utf8");
  assert.match(inspector, /if \(e\.key === "Escape"\) onClose\(\)/);
  assert.match(inspector, /data-testid="inspector-copy-json"/);
  assert.match(inspector, /neighborCount:\s*neighbors\.length/);

  const ribbon = readFileSync("src/components/mind/dashboard-3d/nexus-pulse-ribbon.tsx", "utf8");
  assert.match(ribbon, /Loaded evidence composition:/);
});
