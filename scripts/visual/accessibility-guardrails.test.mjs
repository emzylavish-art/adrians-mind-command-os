import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const command = read("../../src/components/mind/command-app.tsx");
const nuance = read("../../src/components/mind/nuance-call.tsx");
const styles = read("../../src/components/mind/visual-system.css");
const destinations = read("./destinations.mjs");

function luminance(hex) {
  const values = hex.match(/[a-f0-9]{2}/gi).map((value) => parseInt(value, 16) / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
}
function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

test("account menu accessible name preserves its visible account label", () => {
  assert.match(command, /aria-label=\\{accountLabel\\}/);
  assert.doesNotMatch(command, /aria-label=\\{\x60Account menu for \\x24\\{accountLabel\\}\\x60\\}/);
});

test("video call heading does not skip the section heading level", () => {
  assert.match(nuance, /<h2 className="font-semibold">Video call<\\/h2>/);
});

test("light-theme selected controls use an AA-compliant foreground/background pair", () => {
  assert.match(styles, /html\\[data-theme="light"\\] #mind-workspace \\.main-stage button\\.bg-accent[\\s\\S]*?background-color: var\\(--mind-accent\\)[\\s\\S]*?color: #ffffff/);
  assert.ok(contrast("#ffffff", "#5d47d8") >= 4.5);
});

test("muted text and disabled controls are not dimmed below AA contrast", () => {
  assert.match(styles, /#mind-workspace \\.text-muted \\{[\\s\\S]*?color: var\\(--mind-muted\\) !important;[\\s\\S]*?opacity: 1 !important;/);
  assert.match(styles, /#mind-workspace li:has\\(> p\\.text-muted\\) \\{[\\s\\S]*?opacity: 1 !important;/);
  assert.match(styles, /#mind-workspace \\.workspace-tabs > button:not\\(\\[aria-selected="true"\\]\\)/);
  assert.ok(contrast("#aab5c9", "#0b0f19") >= 4.5);
  assert.ok(contrast("#52617a", "#ffffff") >= 4.5);
});

test("help visual audit waits for the rendered Help center heading", () => {
  assert.match(destinations, /label: "Help", view: "help", more: true, heading: "Help center"/);
});
