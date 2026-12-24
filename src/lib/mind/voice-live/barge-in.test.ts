import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideBargeInCutoff } from "./barge-in.ts";

describe("voice-live barge-in", () => {
  it("cuts mid-delta when assistant is playing and cancel allowed", () => {
    const r = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: 0,
      nowMs: 5000,
      cancelAllowed: true,
    });
    assert.equal(r.cut, true);
    assert.equal(r.sendCancel, true);
  });

  it("honors echo guard shortly after assistant audio starts", () => {
    const r = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: 1000,
      nowMs: 1100,
      cancelAllowed: true,
      echoGuardMs: 400,
    });
    assert.equal(r.cut, false);
    assert.equal(r.reason, "echo_guard");
  });

  it("does nothing when idle / budget exhausted", () => {
    assert.equal(
      decideBargeInCutoff({
        assistantPlaying: false,
        speakingStartedAtMs: null,
        nowMs: 1,
        cancelAllowed: true,
      }).reason,
      "idle",
    );
    assert.equal(
      decideBargeInCutoff({
        assistantPlaying: true,
        speakingStartedAtMs: 0,
        nowMs: 9999,
        cancelAllowed: false,
      }).reason,
      "budget_exhausted",
    );
  });

  it("handles non-finite or zero echoGuardMs and non-finite speakingStartedAtMs safely", () => {
    // NaN echoGuardMs falls back to default 400ms guard (does NOT disable echo guard)
    const nanGuard = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: 1000,
      nowMs: 1100,
      cancelAllowed: true,
      echoGuardMs: Number.NaN,
    });
    assert.equal(nanGuard.cut, false);
    assert.equal(nanGuard.reason, "echo_guard");

    // 0 echoGuardMs disables echo guard even on slight clock skew
    const zeroGuard = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: 1000,
      nowMs: 995,
      cancelAllowed: true,
      echoGuardMs: 0,
    });
    assert.equal(zeroGuard.cut, true);
    assert.equal(zeroGuard.reason, "speech_started");

    // Negative echoGuardMs clamps to 0
    const negGuard = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: 1000,
      nowMs: 1010,
      cancelAllowed: true,
      echoGuardMs: -250,
    });
    assert.equal(negGuard.cut, true);

    // Non-finite speakingStartedAtMs treats start as unknown (0) so barge-in proceeds
    const nanStarted = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: Number.NaN,
      nowMs: 1010,
      cancelAllowed: true,
    });
    assert.equal(nanStarted.cut, true);
  });
});
