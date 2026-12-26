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

  it("caps runaway transcripts without splitting surrogate pairs and strips LRM/RLM/ALM marks (cycle 671)", () => {
    const withBidi = routeVoiceModeTranscript("\u061C\u200E\u200F  hi  ");
    assert.equal(withBidi.overlayTranscript, "hi");
    assert.equal(withBidi.sendAsChatTurn, true);

    const huge = "a".repeat(3999) + "😀tail";
    const capped = routeVoiceModeTranscript(huge);
    assert.equal(capped.overlayTranscript.length, 3999);
    assert.equal(capped.overlayTranscript.charCodeAt(3998), "a".charCodeAt(0));
    assert.equal(capped.composerDraft, "");
    assert.equal(capped.sendAsChatTurn, true);
  });
  it("bounds oversized raw scans and returns a frozen routing object (cycle 698)", () => {
    const huge = "x".repeat(80_000);
    const r = routeVoiceModeTranscript(huge);
    assert.equal(r.overlayTranscript.length, 4_000);
    assert.equal(r.composerDraft, "");
    assert.equal(r.sendAsChatTurn, true);
    assert.equal(Object.isFrozen(r), true);
  });
});
