import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";

describe("Cycle 7 global OS resilience & accessibility contracts", () => {
  it("os-network-banner listens strictly to browser online/offline events without polling", () => {
    const src = readFileSync("src/components/mind/os-network-banner.tsx", "utf8");
    assert.ok(src.includes('window.addEventListener("offline", onOffline)'));
    assert.ok(src.includes('window.addEventListener("online", onOnline)'));
    assert.ok(!src.includes("fetch("), "network banner must never issue background probes");
    assert.ok(src.includes('data-testid="os-network-banner"'));
  });

  it("root route mounts OsNetworkBanner and provides Retry page button on errorComponent", () => {
    const src = readFileSync("src/routes/__root.tsx", "utf8");
    assert.ok(src.includes("<OsNetworkBanner />"));
    assert.ok(src.includes("Retry page"));
  });

  it("os-design-tokens honors explicit high-contrast and reduced-motion toggles + daylight overrides", () => {
    const css = readFileSync("src/components/mind/os-design-tokens.css", "utf8");
    assert.ok(css.includes('html[data-adrian-contrast="high"]'));
    assert.ok(css.includes('html[data-adrian-motion="reduce"]'));
    assert.ok(css.includes('.text-red-300'));
    assert.ok(css.includes('.via-slate-900\\/60'));
  });

  it("nexus-minimap center hub acts as an accessible Nexus overview reset button", () => {
    const src = readFileSync("src/components/mind/dashboard-3d/nexus-minimap.tsx", "utf8");
    assert.ok(src.includes('aria-label="Return to Nexus overview"'));
    assert.ok(src.includes('onSelect("nexus")'));
  });
});
