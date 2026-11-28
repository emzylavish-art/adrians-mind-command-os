import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { replyActions, replyCapabilityLines, replyHasSources, replySourceLinks } from "./reply-actions.ts";

describe("reply actions", () => {
  it("shows stop instead of play and regenerate while those states are active", () => {
    const actions = replyActions({ role: "assistant", busy: true, speaking: true, hasSources: false });
    assert.equal(actions.includes("read-aloud"), false);
    assert.equal(actions.includes("regenerate"), false);
    assert.equal(actions.includes("stop-playback"), true);
    assert.equal(actions.includes("stop-generating"), true);
  });

  it("hides sources until the reply actually has them", () => {
    assert.equal(replyActions({ role: "assistant", busy: false, speaking: false, hasSources: false }).includes("sources"), false);
    assert.equal(replyActions({ role: "assistant", busy: false, speaking: false, hasSources: true }).includes("sources"), true);
  });

  it("uses prose links and ignores a link that exists only inside fenced code", () => {
    assert.equal(replyHasSources("See https://example.com/docs for the note."), true);
    assert.deepEqual(replySourceLinks("Read [the note](https://example.com/docs)."), [{ href: "https://example.com/docs", label: "the note" }]);
    assert.equal(replyHasSources("```\nhttps://example.com/hidden\n```"), false);
    assert.equal(replyHasSources("No citations were created. https://example.com/ignored"), false);
  });

  it("lists capabilities without claiming a device ran them", () => {
    const lines = replyCapabilityLines();
    assert.ok(lines.length > 0);
    assert.ok(lines.every((line) => line.includes("not connected") || line.includes("local only")));
    assert.equal(lines.some((line) => /EliteBook|iPhone|verified on/i.test(line)), false);
  });
});
