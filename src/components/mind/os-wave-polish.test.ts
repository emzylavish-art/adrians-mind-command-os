import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { buildNexusBriefSvg, escapeSvgText } from "./dashboard-3d/nexus-brief-export.ts";
import { applyOsTheme, readOsTheme } from "./os-shell-events.ts";
import {
  createDefaultAdrianShield,
  createTemporalStateStore,
  decideToolCall,
  recordVerifiedResult,
} from "../../lib/mind/frontier/temporal-shield.ts";
import { rankModelsWithFdrAbstention } from "../../lib/mind/frontier/conformal-calibrator.ts";

describe("Wave A–C polish & safety contracts", () => {
  it("escapes XML special characters and renders exact evidence counts in Nexus brief SVG", () => {
    assert.equal(escapeSvgText(`<script>"x"&'y'</script>`), "&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;");
    const svg = buildNexusBriefSvg({
      world: `agents<img src=x onerror=alert(1)>`,
      evidence: {
        observed: 4,
        active: 2,
        saved: 7,
        attention: 1,
        unavailable: 0,
        unknown: 3,
      },
      totalRecords: 17,
      attentionCount: 1,
      checkedAt: "2026-12-15T22:00:00Z",
    });
    assert.ok(svg.includes("&lt;img src=x onerror=alert(1)&gt;"));
    assert.ok(!svg.includes("<img src=x"));
    assert.ok(svg.includes("Total Loaded: 17"));
    assert.ok(svg.includes("Attention: 1"));
    assert.ok(svg.includes("zero fabricated telemetry"));
  });

  it("handles OS theme helpers safely in SSR / Node without window or document", () => {
    assert.equal(readOsTheme(), "obsidian");
    assert.doesNotThrow(() => applyOsTheme("daylight"));
    assert.doesNotThrow(() => applyOsTheme("graphite"));
  });

  it("wires Titanium Daylight and Graphite overrides for Omnibar, Shell Rail, and Frontier", () => {
    const paletteCss = readFileSync("src/components/mind/os-command-palette.css", "utf8");
    const tokensCss = readFileSync("src/components/mind/os-design-tokens.css", "utf8");
    const frontierRoute = readFileSync("src/routes/frontier.tsx", "utf8");
    const paletteTsx = readFileSync("src/components/mind/os-command-palette.tsx", "utf8");

    assert.ok(paletteCss.includes(`html[data-adrian-theme="daylight"] .os-cmd-dialog`));
    assert.ok(paletteCss.includes(`html[data-adrian-theme="graphite"] .os-cmd-dialog`));
    assert.ok(tokensCss.includes(`.os-frontier-bg`));
    assert.ok(tokensCss.includes(`html[data-adrian-theme="daylight"] .text-cyan-300`));
    assert.ok(frontierRoute.includes("os-skeleton"));
    assert.ok(frontierRoute.includes("os-frontier-bg"));
    assert.ok(paletteTsx.includes("CHORD_ROUTES"));
    assert.ok(paletteTsx.includes("adrian:research-reading-queue"));
  });

  it("Workflow DAG LTL₃ dry-run blocks untrusted web read followed by irreversible email without approval", () => {
    const contracts = createDefaultAdrianShield();
    const state = createTemporalStateStore();
    const webTags = ["web_search", "external_read", "untrusted_content"];
    assert.equal(decideToolCall(contracts, state, { tool: "web_search", tags: webTags, irreversible: false }).allowed, true);
    recordVerifiedResult(state, contracts, { tool: "web_search", tags: webTags, ok: true, irreversible: false, verifiedResult: true });

    const blocked = decideToolCall(contracts, state, { tool: "gmail_send", tags: ["gmail_send", "external_write"], irreversible: true });
    assert.equal(blocked.allowed, false);
  });

  it("Model Arena BH-FDR abstains on noisy ties and separates clear wins", () => {
    const rows = rankModelsWithFdrAbstention([
      { name: "Tier1-Local", scores: [0.71, 0.74, 0.69, 0.72, 0.73, 0.70] },
      { name: "Tier2-7B", scores: [0.72, 0.75, 0.68, 0.73, 0.71, 0.72] },
      { name: "Tier3-Cloud", scores: [0.88, 0.90, 0.87, 0.91, 0.89, 0.90] },
    ], 0.2);
    const localPair = rows.find((r) => r.modelA === "Tier1-Local" && r.modelB === "Tier2-7B");
    const cloudPair = rows.find((r) => r.modelA === "Tier1-Local" && r.modelB === "Tier3-Cloud");
    assert.equal(localPair?.decision, "abstain_tie");
    assert.equal(cloudPair?.decision, "declare_B_better");
  });
});
