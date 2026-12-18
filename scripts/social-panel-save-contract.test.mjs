import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const app = readFileSync(new URL("../public/apps/social/app.js", import.meta.url), "utf8");

test("Social panel capture uses the rendered panel title and optional link state", () => {
  const match = app.match(/queryRoot\.querySelector\("#save-panel"\)\.onclick = async \(\) => \{([\s\S]*?)\n\};/);
  assert.ok(match, "save-panel handler must remain registered");
  const handler = match[1];
  assert.match(handler, /const panelTitle = queryRoot\.querySelector\("#panel-title"\)\?\.textContent \?\? ""/);
  assert.match(handler, /const linkStateEl = queryRoot\.querySelector\("#link-state"\)/);
  assert.match(handler, /linkStateEl \? linkStateEl\.textContent : ""/);
  assert.match(handler, /await act\("\/api\/captures", \{ name: panelTitle, text \}\)/);
  assert.doesNotMatch(handler, /\blinkState\b(?!El)/, "handler must not reference the historical undeclared linkState identifier");
});
