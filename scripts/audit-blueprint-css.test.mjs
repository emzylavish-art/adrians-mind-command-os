import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const queue = read("../src/components/mind/composer-queue.css");
const search = read("../src/components/mind/command-search.css");
const shell = read("../src/components/mind/gpt-shell.css");
const styles = read("../src/styles.css");

test("mobile queue dialog neutralizes both transform and translate offsets", () => {
  const rule = queue.match(/\.overlay-panel\.composer-queue-dialog\s*\{[^}]*\}/s)?.[0] ?? "";
  assert.match(rule, /translate:\s*none\s*!important/);
  assert.match(rule, /transform:\s*none\s*!important/);
  assert.match(rule, /max-height:\s*min\(78dvh,\s*42rem\)/);
});

test("command palette escapes the composer stacking context", () => {
  assert.match(search, /#mind-workspace \.topbar\s*\{[^}]*z-index:\s*100\s*!important/s);
  assert.match(search, /#mind-workspace #command-palette[\s\S]*?z-index:\s*1200\s*!important/);
});

test("More menu labels override the icon-only zero-font toolbar rule", () => {
  assert.match(shell, /\.main-stage \.gpt-home form \.composer-more__menu button[\s\S]*?font-size:\s*\.875rem\s*!important/);
  assert.match(shell, /\.composer-more__menu \[role="menuitem"\]/);
});

test("home composer icons use a readable foreground in light mode", () => {
  assert.match(shell, /html\[data-theme="light"\] \.main-stage \.gpt-home form[\s\S]*?stroke:\s*#0f172a\s*!important/);
});

test("connector cards cannot collapse into the audited four-column narrow tiles", () => {
  assert.match(styles, /\.main-stage \[aria-label="Connector directory"\] \.connector-catalog-grid\s*\{[^}]*repeat\(auto-fill, minmax\(min\(100%, 220px\), 1fr\)\)/s);
  assert.match(styles, /\.connector-catalog-card\s*\{[^}]*min-height:\s*10\.75rem/s);
});
