import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Cycle 10: no child Frontier panel renders a duplicate nested role='tabpanel'", () => {
  const children = [
    "src/components/mind/frontier-arena-panel.tsx",
    "src/components/mind/frontier-phase2-panels.tsx",
    "src/components/mind/frontier-phase3-panels.tsx",
    "src/components/mind/frontier-science-panels.tsx",
    "src/components/mind/frontier-sovereignty-panel.tsx",
    "src/components/mind/frontier-workflow-dag.tsx",
  ];
  for (const file of children) {
    const src = readFileSync(file, "utf8");
    assert.doesNotMatch(src, /role="tabpanel"/, `${file} must not nest role="tabpanel" inside FrontierObservatory`);
  }
  const host = readFileSync("src/components/mind/frontier-observatory.tsx", "utf8");
  assert.equal((host.match(/role="tabpanel"/g) ?? []).length, 11);
});

test("Cycle 10: Blueprint, Lab, Science Spine & Graph SVG expose exports, clear/zoom & accessible labels", () => {
  const p2 = readFileSync("src/components/mind/frontier-phase2-panels.tsx", "utf8");
  assert.match(p2, /adrians-mind-blueprint\/v1/);
  assert.match(p2, /data-testid="blueprint-export-json"/);
  assert.match(p2, /nodeLabelById\.get\(id\) \?\? id/);
  assert.match(p2, /role="status"/);

  const p3 = readFileSync("src/components/mind/frontier-phase3-panels.tsx", "utf8");
  assert.match(p3, /adrians-mind-lab-report\/v1/);
  assert.match(p3, /backupPassphraseIncluded:\s*false/);
  assert.match(p3, /data-testid="lab-export-json"/);
  assert.match(p3, /autoComplete="new-password"/);
  assert.match(p3, /type="search"/);

  const sci = readFileSync("src/components/mind/frontier-science-panels.tsx", "utf8");
  assert.match(sci, /adrians-mind-science-spine\/v1/);
  assert.match(sci, /data-testid="science-export-json"/);

  const svg = readFileSync("src/components/mind/frontier-graph-svg.tsx", "utf8");
  assert.match(svg, /Zoom out graph/);
  assert.match(svg, /Zoom in graph/);
  assert.match(svg, /aria-pressed=\{active\}/);
  assert.match(svg, /more omitted/);
});
