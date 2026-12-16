import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";

describe("Cycle 4 OS evolution contracts", () => {
  it("os-shell-events dispatches OS_THEME_EVENT so rail & palette stay live-synced", () => {
    const src = readFileSync("src/components/mind/os-shell-events.ts", "utf8");
    assert.ok(src.includes("export const OS_THEME_EVENT ="));
    assert.ok(src.includes("export const OS_THEME_KEY ="));
    assert.ok(src.includes("window.dispatchEvent(new CustomEvent(OS_THEME_EVENT"));
  });

  it("os-shell-rail formats UTC clock honestly and listens for theme sync + shows chord tooltips", () => {
    const src = readFileSync("src/components/mind/os-shell-rail.tsx", "utf8");
    assert.ok(src.includes('timeZone: "UTC"'), "UTC label must actually format UTC timezone");
    assert.ok(src.includes("window.addEventListener(OS_THEME_EVENT, onTheme)"));
    assert.ok(src.includes('window.addEventListener("storage", onStorage)'));
    assert.ok(src.includes('shortcut: "G P"'));
  });

  it("os-command-palette covers all 11 Frontier tabs, G P chord, fuzzy scoring & ARIA active descendant", () => {
    const src = readFileSync("src/components/mind/os-command-palette.tsx", "utf8");
    const requiredTabs = [
      "signals",
      "graph",
      "twin",
      "blueprint",
      "workflows",
      "council",
      "arena",
      "timeline",
      "lab",
      "science",
      "sovereignty",
    ];
    for (const tab of requiredTabs) {
      assert.ok(src.includes(`jumpToFrontierTab("${tab}")`), `palette missing Frontier tab: ${tab}`);
    }
    assert.ok(src.includes('p: "/personas"'), "missing G P chord route");
    assert.ok(src.includes("function scorePaletteMatch("), "missing fuzzy scoring helper");
    assert.ok(src.includes("aria-activedescendant="), "missing listbox aria-activedescendant");
    assert.ok(src.includes('event.key === "Home"') && src.includes('event.key === "End"'));
  });

  it("frontier-observatory supports ?tab= URL deep-linking, popstate, arrow keys & JSON snapshot export", () => {
    const src = readFileSync("src/components/mind/frontier-observatory.tsx", "utf8");
    assert.ok(src.includes('url.searchParams.set("tab", next)'));
    assert.ok(src.includes('new URLSearchParams(window.location.search).get("tab")'));
    assert.ok(src.includes('window.addEventListener("popstate", onPopState)'));
    assert.ok(src.includes('e.key === "ArrowRight"') && src.includes('e.key === "ArrowLeft"'));
    assert.ok(src.includes("data-testid=\"frontier-export-json\""));
    assert.ok(src.includes("adrians-mind-frontier-snapshot/v1"));
  });

  it("nexus-time-scrubber supports keyboard replay controls and active event title readout", () => {
    const src = readFileSync("src/components/mind/dashboard-3d/nexus-time-scrubber.tsx", "utf8");
    assert.ok(src.includes('e.key === " "'));
    assert.ok(src.includes('e.key === "ArrowLeft"') && src.includes('e.key === "ArrowRight"'));
    assert.ok(src.includes('e.key === "Home"') && src.includes('e.key === "End"'));
    assert.ok(src.includes("activeItem.name"));
  });
});
