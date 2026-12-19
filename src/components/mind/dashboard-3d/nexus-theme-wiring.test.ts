import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const commandNexus = read("../command-nexus.tsx");
const nexusCss = read("./nexus.css");
const nexusTheme = read("./nexus-theme.css");
const spatialHud = read("./spatial-graph/spatial-graph-hud.tsx");
const spatialTheme = read("./spatial-graph/spatial-graph-theme.css");

describe("Command Nexus appearance contract", () => {
  it("consumes the application-wide data-theme and shared color tokens without a dashboard preference", () => {
    assert.match(commandNexus, /import "\.\/dashboard-3d\/nexus-theme\.css";/);
    assert.match(nexusTheme, /html\[data-theme="light"\] \.nexus-root/);
    for (const token of ["--color-bg", "--color-surface", "--color-fg", "--color-muted", "--color-line"]) {
      assert.ok(nexusTheme.includes(`var(${token}`), `light palette should consume ${token}`);
    }
    assert.doesNotMatch(nexusCss, /html\[data-adrian-theme="daylight"\] \.nexus-root/);
    assert.match(nexusCss, /button:hover:not\(\.os-shell-cmdk\)/);
    assert.match(nexusTheme, /button:not\(\.os-shell-cmdk\)/);
    assert.doesNotMatch(nexusTheme, /localStorage|sessionStorage|setItem\(|data-dash-theme/);
  });

  it("keeps the spatial canvas and its node labels legible while the surrounding chrome adapts", () => {
    assert.match(nexusTheme, /3D stage stays a dark/);
    assert.match(nexusTheme, /\.nexus-stage-hud,[\s\S]*?\.nexus-minimap/);
    assert.match(nexusTheme, /\.nexus-node-label,[\s\S]*?color: #f0efff/);
    assert.match(nexusTheme, /\.nexus-search\s*\{[\s\S]*?background-color: transparent/);
  });

  it("skins the interactive Spatial Graph rails and swatch drawer from the same global mode", () => {
    assert.match(spatialHud, /import "\.\/spatial-graph-theme\.css";/);
    assert.match(spatialTheme, /html\[data-theme="light"\]/);
    for (const selector of [".sg-tree", ".sg-drawer-body", ".sg-bottombar", ".sg-shape-menu", ".sg-swatch"]) {
      assert.ok(spatialTheme.includes(selector), `light palette should cover ${selector}`);
    }
    assert.match(spatialTheme, /\.sg-swatch\[aria-checked="true"\]/);
    assert.match(spatialTheme, /:focus-visible/);
  });
});
