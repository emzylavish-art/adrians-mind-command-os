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
