import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("integrations board is not split into side columns", () => {
  const css = readFileSync(new URL("../../components/mind/gpt-shell.css", import.meta.url), "utf8");
  const start = css.indexOf("#owner-integrations {");
  assert.notEqual(start, -1);
  const block = css.slice(start, css.indexOf("#owner-integrations > .integration-card"));
  assert.match(block, /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.doesNotMatch(block, /repeat\(2,/);
  assert.doesNotMatch(block, /repeat\(3,/);
});
