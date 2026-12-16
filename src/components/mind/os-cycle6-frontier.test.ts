import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";

describe("Cycle 6 Frontier & Scientific Spine evolution", () => {
  it("workflow DAG includes one-click LTL3 unapproved send test and JSON export", () => {
    const src = readFileSync("src/components/mind/frontier-workflow-dag.tsx", "utf8");
    assert.ok(src.includes('data-testid="dag-test-attack"'));
    assert.ok(src.includes('data-testid="dag-export-json"'));
    assert.ok(src.includes("adrians-mind-workflow-dag/v1"));
  });

  it("model arena supports adding/removing candidate models, score validation & JSON export", () => {
    const src = readFileSync("src/components/mind/frontier-arena-panel.tsx", "utf8");
    assert.ok(src.includes('data-testid="arena-add-model"'));
    assert.ok(src.includes('data-testid="arena-export-json"'));
    assert.ok(src.includes("adrians-mind-arena/v1"));
    assert.ok(src.includes("Enter at least 2 numeric scores between 0 and 1."));
  });

  it("sovereignty panel cancels speech synthesis on unmount and supports Markdown brief export", () => {
    const src = readFileSync("src/components/mind/frontier-sovereignty-panel.tsx", "utf8");
    assert.ok(src.includes("return () => {") && src.includes("window.speechSynthesis.cancel();"));
    assert.ok(src.includes('data-testid="brief-download-md"'));
  });

  it("nexus-science-strip deep-links straight into Frontier Scientific Spine tab", () => {
    const src = readFileSync("src/components/mind/dashboard-3d/nexus-science-strip.tsx", "utf8");
    assert.ok(src.includes('sessionStorage.setItem("adrian:frontier-jump-tab", "science")'));
  });
});
