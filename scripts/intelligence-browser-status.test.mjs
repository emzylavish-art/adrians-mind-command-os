import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("an empty local browser-session list does not claim remote browsing has stopped", () => {
  const source = readFileSync(new URL("../src/components/mind/eve-workbench.tsx", import.meta.url), "utf8");
  assert.match(source, /No browser session is recorded in this workspace\. Remote browser status is not confirmed here\./);
  assert.doesNotMatch(source, /No browser session is recorded\. Remote browsing is not running\./);
});
