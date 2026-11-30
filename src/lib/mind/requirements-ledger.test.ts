import assert from "node:assert/strict";
import test from "node:test";
import { REQUIREMENTS } from "./requirements.ts";
import { CAPABILITIES } from "./registry.ts";

test("the owner ledger does not deny a used image, a named search provider, or a saved Gmail authorization", () => {
  const media = REQUIREMENTS.find((row) => row.id === "R-MEDIA");
  const research = REQUIREMENTS.find((row) => row.id === "R-RESEARCH");
  const gmail = REQUIREMENTS.find((row) => row.id === "R-GMAIL-ACCOUNTS");
  assert.match(media?.note ?? "", /has been used/);
  assert.doesNotMatch(media?.note ?? "", /Not called/);
  assert.match(research?.note ?? "", /server search provider/);
  assert.doesNotMatch(research?.note ?? "", /No search endpoint or key is configured/);
  assert.match(gmail?.note ?? "", /authorization can be saved/);
  assert.doesNotMatch(gmail?.note ?? "", /OAuth is not configured/);
  assert.doesNotMatch(CAPABILITIES.find((item) => item.id === "image")?.why ?? "", /It is not called/);
  assert.doesNotMatch(CAPABILITIES.find((item) => item.id === "gmail")?.why ?? "", /OAuth is not configured/);
});
