import assert from "node:assert/strict";
import { test } from "node:test";
import { hasControlChar, replaceControlChars } from "./control-chars.ts";

test("control-chars preserves exact ASCII ranges", () => {
  assert.equal(hasControlChar("plain text 123"), false);
  assert.equal(hasControlChar("a\tb\nc\rd"), true);
  assert.equal(hasControlChar("a\tb\nc\rd", { keepWhitespace: true }), false);
  assert.equal(hasControlChar("a\u0000b", { keepWhitespace: true }), true);
  assert.equal(hasControlChar("a\u007fb"), true);
  assert.equal(hasControlChar("a\u007fb", { includeDel: false }), false);
  assert.equal(hasControlChar("a b", { includeSpace: true }), true);
  assert.equal(hasControlChar("a b", { includeSpace: false }), false);

  assert.equal(replaceControlChars("ok", " "), "ok");
  assert.equal(replaceControlChars("a\u0000b\u001fc\u007fd", " "), "a b c d");
  assert.equal(replaceControlChars("a\tb\nc\u0000d\u007fe", "", { keepWhitespace: true }), "a\tb\ncde");
  assert.equal(replaceControlChars("a\tb\u000bd\u007fe", " ", { keepWhitespace: true, includeDel: false }), "a\tb d\u007fe");
});
