import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const source = readFileSync(new URL("./command-nexus.tsx", import.meta.url), "utf8");
const relativeTime = readFileSync(new URL("../../lib/mind/dashboard/relative-time.ts", import.meta.url), "utf8");
const css = readFileSync(new URL("./dashboard-3d/nexus.css", import.meta.url), "utf8");

describe("command nexus freshness and public orientation wiring", () => {
  it("ticks freshness through the relative-time helper instead of a static label", () => {
    assert.match(source, /nexusRelativeDelay,nexusRelativeTime/);
    assert.match(source, /<FreshnessTicker /);
    assert.doesNotMatch(source, /Last check "\+fmt\(/);
  });
  it("keeps the absolute timestamp available on hover", () => {
    assert.match(source, /const title=checkedAt&&Number\.isFinite/);
    assert.match(source, /title=\{title\}/);
  });
  it("greets signed-out visitors with orientation and a real sign-in path", () => {
    assert.match(source, /data-testid="nexus-public-intro"/);
    assert.match(source, /href="\/login\?next=%2Fdashboard"/);
    assert.match(source, /\{!ownerId&&isRoot&&!query&&<PublicIntro\/>\}/);
  });
  it("never invents an age for missing or future timestamps", () => {
    assert.match(relativeTime, /export function nexusRelativeTime/);
    assert.match(relativeTime, /"time unknown"/);
    assert.match(relativeTime, /elapsed < 1000\) return "just now"/);
  });
  it("offers a guarded slash shortcut that focuses the dashboard search", () => {
    assert.match(source, /event\.key!=="\/"/);
    assert.match(source, /input\.focus\(\)/);
    assert.match(source, /input\.select\(\)/);
    assert.match(source, /os-command-palette/);
  });
  it("surfaces a five-second attention verdict in the header", () => {
    assert.match(source, /data-testid="nexus-attention-pill"/);
    assert.match(source, /setFilter\("attention"\)/);
    assert.match(source, /nexus-status-pill nexus-attention-pill/);
  });
  it("styles the attention pill with the existing attention palette", () => {
    assert.match(css, /\.nexus-status-pill\.nexus-attention-pill\{background:#3b2c1c/);
  });
  it("encodes 24h chart outcomes with threshold tones and full tooltips", () => {
    assert.match(source, /data-tone=\{tone\}/);
    assert.match(source, /bin\.failed>0\?"bad":bin\.unknown>0\?"warn"/);
    assert.match(source, /bin\.acknowledged\+" acknowledged/);
    assert.match(css, /\.nexus-chart-bin i\[data-tone=bad\]/);
    assert.match(css, /\.nexus-chart-bin i\[data-tone=ok\]/);
  });
  it("turns empty search results into next-action suggestions", () => {
    assert.match(source, /className="nexus-empty-state"/);
    assert.match(source, /onClick=\{\(\)=>\{setQuery\(term\);setFilter\("all"\);\}\}/);
  });
});

describe("command nexus operational depth", () => {
  it("announces stale-while-revalidate sync state on the header pill", () => {
    assert.match(source, /data-sync=\{revalidating\?"syncing":watchMode\}/);
    assert.match(source, /revalidating=busy&&dataAge>NEXUS_REFRESH_MS\*2/);
    assert.match(source, /const syncLabel=revalidating\?"Syncing…":updateLabel/);
    assert.match(source, /className="nexus-status-pill" role="status"/);
  });
  it("applies palette view actions through one listener with a cross-route queue", () => {
    assert.match(source, /NEXUS_VIEW_EVENT/);
    assert.match(source, /adrian:nexus-view-queued/);
    assert.match(source, /action==="focus-search"/);
    assert.match(source, /action==="filter-attention"/);
    assert.match(source, /action==="mode-spatial"/);
    assert.match(source, /action==="mode-split"/);
    assert.match(source, /action==="mode-analytics"/);
    assert.match(source, /action==="refresh"/);
    assert.match(source, /action==="panels"/);
    assert.match(source, /action==="safety"/);
  });
  it("routes destructive safety through the existing confirm step, never direct stop", () => {
    assert.match(source, /safetyRef\.current\?\.querySelector\("button"\)\?\.focus\(\{preventScroll:true\}\)/);
    assert.doesNotMatch(source, /action==="stop"|action==="halt"|action==="resume"/);
  });
  it("shows designed failure blocks for unreachable sources and telemetry", () => {
    assert.match(source, /data-testid="nexus-source-failure"/);
    assert.match(source, /data-testid="nexus-telemetry-failure"/);
    assert.match(source, /data-testid="nexus-telemetry-stale"/);
    assert.match(source, /role="alert" data-testid="nexus-source-failure"/);
  });
  it("persists filter and mode to localStorage with a sessionStorage migration read", () => {
    assert.match(source, /localStorage\.getItem\(storageKey\)\?\?sessionStorage\.getItem\(storageKey\)/);
    assert.match(source, /favorites,filter,mode:analysis\?"analytics":splitDeck\?"split":"spatial"/);
    assert.match(source, /isNexusFilter\(parsed\.filter\)/);
  });
});
