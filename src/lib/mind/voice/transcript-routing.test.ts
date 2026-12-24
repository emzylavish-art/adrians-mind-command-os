import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { routeVoiceModeTranscript } from "./transcript-routing.ts";

describe("routeVoiceModeTranscript", () => {
  it("keeps overlay text but clears composer draft", () => {
    const r = routeVoiceModeTranscript("  What time is it?  ");
    assert.equal(r.overlayTranscript, "What time is it?");
    assert.equal(r.composerDraft, "");
    assert.equal(r.sendAsChatTurn, true);
  });

  it("rejects empty transcripts", () => {
    const r = routeVoiceModeTranscript("   ");
    assert.equal(r.sendAsChatTurn, false);
    assert.equal(r.composerDraft, "");
  });

  it("strips control/BiDi artifacts and rejects control-only transcripts", () => {
    const clean = routeVoiceModeTranscript("\u0000\u202E  Hello\u0007 world  ");
    assert.equal(clean.overlayTranscript, "Hello world");
    assert.equal(clean.composerDraft, "");
    assert.equal(clean.sendAsChatTurn, true);

    const garbage = routeVoiceModeTranscript("\u0000\u0007\u001B\u202E   ");
    assert.equal(garbage.overlayTranscript, "");
    assert.equal(garbage.composerDraft, "");
    assert.equal(garbage.sendAsChatTurn, false);
  });

  it("handles null, undefined, or non-string runtime inputs safely", () => {
    for (const bad of [null, undefined, 123 as unknown as string]) {
      const r = routeVoiceModeTranscript(bad);
      assert.equal(r.overlayTranscript, "");
      assert.equal(r.composerDraft, "");
      assert.equal(r.sendAsChatTurn, false);
    }
  });
});
