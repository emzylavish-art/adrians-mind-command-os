import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { describe, it } from "node:test";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const app = read("src/components/mind/command-app.tsx");
const data = JSON.parse(read("src/components/mind/sidebar-icons.json"));

describe("sidebar icon set", () => {
  it("provides matching consistent SVG assets for every icon component", () => {
    const files = readdirSync(new URL("../public/icons/sidebar/", import.meta.url)).sort();
    assert.deepEqual(files, Object.keys(data).map(key => key + ".svg").sort());
    for (const [key, icon] of Object.entries(data)) {
      const svg = read("public/icons/sidebar/" + key + ".svg");
      assert.match(svg, /viewBox="0 0 24 24"/, key);
      assert.match(svg, /stroke="currentColor"/, key);
      assert.match(svg, /stroke-width="1.75"/, key);
      assert.match(svg, /stroke-linecap="round"/, key);
      assert.match(svg, /stroke-linejoin="round"/, key);
      assert.match(svg, /stop-color="#a78bfa"/, key);
      assert.match(svg, /stop-color="#22d3ee"/, key);
      assert.ok(icon.base.length && icon.accent.length, key);
      for (const d of [...icon.base, ...icon.accent]) assert.ok(svg.includes('d="' + d + '"'), key);
    }
  });

  it("uses the new icons while preserving sidebar navigation labels and order", () => {
    const expected = [
      ["build", "Build"], ["trading", "Trading"], ["code", "Intelligence"],
      ["research", "Research"], ["projects", "Projects"], ["files", "Library"],
      ["connected", "Plugins"], ["scheduled", "Scheduled"],
      ["intelligence", "Intelligence Layer"], ["agents", "Bots"], ["tools", "Tools"],
      ["skills", "Skills"], ["voice", "Voice clone"], ["runs", "Runs"],
      ["memory", "Memory"], ["activity", "Activity"], ["help", "Help"],
    ];
    const groups = app.slice(app.indexOf("const NAV_GROUPS:"), app.indexOf("const NAV = "));
    const entries = [...groups.matchAll(/\{ id: "([^"]+)", label: "([^"]+)", icon: WorkspaceShortcuts\.icons\["([^"]+)"\] \}/g)];
    assert.deepEqual(entries.map(m => [m[1], m[2]]), expected);
    for (const m of entries) {
      assert.equal(m[3], m[1]);
      assert.ok(data[m[1]], m[1]);
    }
    const sidebar = app.slice(app.indexOf('<aside id="workspace-sidebar"'));
    const section = sidebar.slice(0, sidebar.indexOf("</aside>"));
    for (const alias of ["NewChat", "TemporaryChat", "Dashboard", "Explore", "ResearchWeb", "Frontier", "Social", "GptWrapper", "Pinned", "Chat", "Settings"]) {
      assert.ok(section.includes("<Sidebar" + alias + " "), alias);
    }
    for (const id of ["command", "speak", "dashboard", "controls", "social"]) {
      assert.ok(section.includes('icon: WorkspaceShortcuts.icons["' + id + '"]'), id);
    }
  });
});
