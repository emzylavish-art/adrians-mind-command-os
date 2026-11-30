import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("hosted Voice settings do not claim the Speak key is stored on this computer", () => {
  const source = readFileSync(new URL("../../components/mind/command-app.tsx", import.meta.url), "utf8");
  assert.equal(source.includes("Speak uses the voice key on this computer."), false);
  assert.equal(
    source.includes("Speak uses the voice key configured on the server, not a key stored in this browser. These choices stay in this browser."),
    true,
  );
});
