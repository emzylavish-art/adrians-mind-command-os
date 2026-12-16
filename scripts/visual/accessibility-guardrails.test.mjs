import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const command = read("../../src/components/mind/command-app.tsx");
const nuance = read("../../src/components/mind/nuance-call.tsx");
const styles = read("../../src/components/mind/visual-system.css");
const destinations = read("./destinations.mjs");
const audit = read("./audit.mjs");
const workspaceNav = read("../../src/lib/mind/workspace-nav.ts");
const intentCatalog = read("../../src/lib/intent/catalog.ts");
const transitions = read("./transition-fixtures.mjs");

function luminance(hex) {
  const values = hex.match(/[a-f0-9]{2}/gi).map((value) => parseInt(value, 16) / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
}
function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

test("account menu label matches visible text without including its decorative initial", () => {
  assert.ok(command.includes("Account menu for " + "$" + "{accountLabel}"));
  assert.ok(command.includes("data-account-initial={accountLabel.slice(0, 1).toUpperCase()}"));
  assert.match(styles, /#mind-workspace \[data-account-initial\]::before\s*\{\s*content: attr\(data-account-initial\);/);
});

test("video call heading does not skip the section heading level", () => {
  assert.match(nuance, /<h2 className="mt-4 text-base font-semibold">Video call<\/h2>/);
});

test("light-theme selected controls use an AA-compliant foreground/background pair", () => {
  assert.match(styles, /html\[data-theme="light"\] #mind-workspace \.main-stage button\.bg-accent[\s\S]*?background-color: var\(--mind-accent\)[\s\S]*?color: #ffffff/);
  assert.ok(contrast("#ffffff", "#5d47d8") >= 4.5);
});

test("muted text, empty states, tabs and disabled controls retain AA contrast", () => {
  assert.match(styles, /#mind-workspace \.text-muted \{[\s\S]*?color: var\(--mind-muted\) !important;[\s\S]*?opacity: 1 !important;/);
  assert.match(styles, /#mind-workspace li:has\(> p\.text-muted\) \{[\s\S]*?opacity: 1 !important;/);
  assert.match(styles, /#mind-workspace \.workspace-tabs > button\[aria-pressed="false"\]/);
  assert.match(styles, /#mind-workspace select\[aria-label="Work project"\]/);
  assert.ok(contrast("#aab5c9", "#0b0f19") >= 4.5);
  assert.ok(contrast("#52617a", "#ffffff") >= 4.5);
});

test("visual navigation matrix includes Dashboard, Trading, Adrian Social and Alerts", () => {
  for (const fragment of [
    'label: "Dashboard", view: "dashboard", heading: "Command Nexus"',
    'label: "Trading", view: "trading", heading: "Adrian Trading"',
    'label: "Adrian Social", view: "social"',
    'label: "Alerts", view: "command"',
  ]) assert.ok(destinations.includes(fragment), "Missing destination: " + fragment);
});

test("public route sweep includes all safe standalone application routes", () => {
  for (const path of ["/dashboard", "/explore", "/research", "/social", "/memory", "/gpt-wrapper", "/login", "/unauthorized", "/personas"]) {
    assert.ok(audit.includes('path: "' + path + '"'), "Missing public route: " + path);
  }
});

test("notification inbox is inspected without activating notification actions", () => {
  assert.match(audit, /getByTestId\("alerts-toggle"\)\.click\(\)/);
  assert.match(audit, /getByTestId\("alerts-panel"\)\.waitFor/);
});

test("cross-origin requests are blocked during visual inspection", () => {
  assert.match(audit, /const url = new URL\(request\.url\(\)\);/);
  assert.match(audit, /const crossOrigin = url\.origin !== auditOrigin;/);
  assert.match(audit, /route\.abort\("blockedbyclient"\)/);
});

test("visual audit records console, page, request and HTTP response failures", () => {
  assert.match(audit, /page\.on\("pageerror"/);
  assert.match(audit, /page\.on\("console"/);
  assert.match(audit, /page\.on\("requestfailed"/);
  assert.match(audit, /page\.on\("response"/);
});

test("production read-only mode blocks API, auth, server functions, mutations and WebSockets", () => {
  assert.match(audit, /VISUAL_READ_ONLY/);
  assert.match(audit, /apiOrAuthPath/);
  assert.match(audit, /blockedProductionApi/);
  assert.match(audit, /blockedMethod/);
  assert.match(audit, /route\.abort\("blockedbyclient"\)/);
  assert.match(audit, /context\.routeWebSocket/);
  assert.match(audit, /refusing to continue/);
  assert.match(audit, /production read-only websocket blocked/);
  assert.match(audit, /report\.blockedRequests\.push/);
});


test("Research workspace and Research website remain distinct destinations", () => {
  assert.ok(command.includes('id: "research-website", label: "Research website"'));
  assert.ok(workspaceNav.includes('label: "Research website"'));
  assert.ok(
    intentCatalog.includes('link.id === "research"') && intentCatalog.includes('`${routeSlug} website`'),
    "intent catalog must disambiguate the /research website route alias from the in-app Research workspace",
  );
});

test("visual transition screenshots wait for settled animations and paint", () => {
  assert.match(transitions, /async function waitForVisualSettled\(page\)/);
  assert.match(transitions, /document\.getAnimations\(\)/);
  assert.match(transitions, /visualSettled: true/);
});

test("Help destination matches the rendered Help center heading", () => {
  assert.match(destinations, /label: "Help", view: "help", more: true, heading: "Help center"/);
});
