import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const palette = readFileSync(new URL("./os-command-palette.tsx", import.meta.url), "utf8");
const events = readFileSync(new URL("./os-shell-events.ts", import.meta.url), "utf8");
const nexus = readFileSync(new URL("./command-nexus.tsx", import.meta.url), "utf8");

describe("OS palette Nexus view actions", () => {
  it("exports a typed view-action contract alongside the jump event", () => {
    assert.match(events, /export const NEXUS_VIEW_EVENT = "adrian:nexus-view"/);
    assert.match(events, /export type NexusViewAction =/);
    for (const action of ["focus-search", "filter-attention", "mode-spatial", "mode-split", "mode-analytics", "refresh", "safety", "panels"]) {
      assert.match(events, new RegExp(`"${action}"`), `missing action ${action}`);
    }
  });
  it("renders a Nexus View group with one entry per action", () => {
    assert.match(palette, /"Command Nexus Worlds", "Nexus View", "Themes & System"/);
    const viewItems = palette.match(/\{ id: "nx-/g) ?? [];
    assert.ok(viewItems.length >= 8, `expected >=8 nx- palette items, saw ${viewItems.length}`);
    for (const action of ["focus-search", "filter-attention", "mode-spatial", "mode-split", "mode-analytics", "refresh", "safety", "panels"]) {
      assert.match(palette, new RegExp(`runNexusView\\("${action}"\\)`), `palette missing ${action}`);
    }
  });
  it("queues the action and navigates when the dashboard is not open", () => {
    assert.match(palette, /sessionStorage\.setItem\("adrian:nexus-view-queued", action\)/);
    assert.match(palette, /window\.location\.pathname === "\/dashboard"/);
    assert.match(palette, /dispatchEvent\(new CustomEvent\(NEXUS_VIEW_EVENT, \{ detail: \{ action \} \}\)\)/);
    assert.match(palette, /void navigate\(\{ to: "\/dashboard" \}\)/);
    // The dashboard consumes the same queue key on mount.
    assert.match(nexus, /sessionStorage\.getItem\("adrian:nexus-view-queued"\)/);
  });
  it("keeps destructive work behind the in-context confirm step", () => {
    assert.match(palette, /label: "Safety controls"/);
    assert.match(palette, /stop keeps its confirm step/);
    assert.doesNotMatch(palette, /runNexusView\("stop"\)|runNexusView\("halt"\)/);
  });
  it("funnels keyboard Enter through recordRun so every item closes the palette", () => {
    assert.match(palette, /event\.key === "Enter" && filtered\[selected\]/);
    assert.match(palette, /recordRun\(filtered\[selected\]\)/);
  });
});
