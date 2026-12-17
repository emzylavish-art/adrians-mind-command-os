// Spatial Graph HUD ↔ Canvas wiring contracts (source-level).
// Guards: stylesheet import, reference control testids, key routing through the
// tested recognizer, real pose recording, hue filter. Plain `r` must never be
// claimed here — it stays camera reset (gestures.test.ts pins the mapping).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const hud = read("./spatial-graph-hud.tsx");
const canvas = read("../nexus-canvas.tsx");

describe("Spatial Graph HUD", () => {
  it("imports its stylesheet", () => {
    assert.match(hud, /import "\.\/spatial-graph\.css";/);
  });

  it("exposes every reference control the drawer and bars need", () => {
    for (const id of ["sg-tree", "sg-customize", "sg-customize-open", "sg-preset-", "sg-bottombar", "sg-morph", "sg-record", "sg-clean", "sg-clean-return", "sg-rec-badge", "sg-shape-"]) {
      assert.ok(hud.includes(id), `missing testid ${id}`);
    }
    assert.match(hud, /aria-label="Close customize drawer"/);
    assert.match(hud, /aria-label="Workspace tree"/);
    assert.match(hud, /aria-label="Search the workspace tree"/);
  });

  it("renders presets from the shared catalogue and swaps sliders for Writing City", () => {
    assert.match(hud, /SHAPES\.map\(/);
    assert.match(hud, /VIEW_PRESETS/);
    assert.match(hud, /shape === "city"[\s\S]*?Tower height/);
    assert.match(hud, /Street width/);
    assert.match(hud, /Colour/);
    assert.match(hud, /Reset Planet/);
  });
});

describe("Canvas spatial wiring", () => {
  it("mounts the HUD behind a Graph layer toggle", () => {
    assert.match(canvas, /import { SpatialGraphHud }/);
    assert.match(canvas, /<SpatialGraphHud/);
    assert.match(canvas, /data-testid="sg-toggle"/);
    assert.match(canvas, /aria-pressed=\{spatial\}/);
  });

  it("routes keys through the tested recognizer and the palette guard", () => {
    assert.match(canvas, /spatialKeyEligible\(e\.target,Boolean\(document\.querySelector\("\[data-testid='os-command-palette'\]"\)\)\)/);
    assert.match(canvas, /spatialKeyAction\(e\.key,e\.shiftKey,e\.metaKey\|\|e\.ctrlKey\)/);
    assert.match(canvas, /action==="clean"\)setClean\(v=>!v\)/);
    assert.match(canvas, /action==="record"\)setRecording\(v=>!v\)/);
    // The spatial handler never defines a "reset" action; plain r reaches the
    // original camera-reset handler below instead.
    assert.doesNotMatch(canvas, /spatialKeyAction[\s\S]{0,400}action==="reset"/);
  });

  it("records real camera poses to a downloadable path and tints via hue", () => {
    assert.match(canvas, /pose:\(\)=>camera&&controls\?/);
    assert.match(canvas, /nexus-camera-path\.json/);
    assert.match(canvas, /controller\.current\?\.pose\(\)/);
    assert.match(canvas, /hue-rotate\(/);
  });

  it("keeps the canvas tree memo fed by the shown scene", () => {
    assert.match(canvas, /const tree=useMemo\(\(\)=>shownScene\.nodes\.filter\(/);
  });
});
