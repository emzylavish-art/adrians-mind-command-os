import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { phaseToLabel, phaseToUiAttr, throttleLiveLevel } from "./types.ts";
import { reduceLivePhaseAfterEvent } from "./live-session.ts";

describe("voice-live state mapping", () => {
  it("maps phases to Visual Polish data-live-voice attrs", () => {
    assert.equal(phaseToUiAttr("connecting", false), "connecting");
    assert.equal(phaseToUiAttr("user_speaking", false), "user-speaking");
    assert.equal(phaseToUiAttr("assistant_speaking", false), "assistant-speaking");
    assert.equal(phaseToUiAttr("interrupted", false), "interrupted");
    assert.equal(phaseToUiAttr("listening", true), "muted");
    assert.equal(phaseToLabel("thinking", false), "Thinking");
    assert.equal(phaseToLabel("user_speaking", false), "You're speaking");
  });

  it("state machine transitions for speech/barge/response", () => {
    assert.equal(reduceLivePhaseAfterEvent("listening", "speech_started"), "user_speaking");
    assert.equal(reduceLivePhaseAfterEvent("assistant_speaking", "barge_cut"), "interrupted");
    assert.equal(reduceLivePhaseAfterEvent("user_speaking", "speech_stopped"), "thinking");
    assert.equal(reduceLivePhaseAfterEvent("thinking", "audio_delta"), "assistant_speaking");
    assert.equal(reduceLivePhaseAfterEvent("assistant_speaking", "response_done"), "listening");
  });

  it("throttles level to ~15Hz and rounds to 2 decimals", () => {
    const a = throttleLiveLevel(0, 10, 0.1234);
    assert.equal(a.emit, true);
    assert.equal(a.value, 0.12);
    const b = throttleLiveLevel(a.at, a.at + 10, 0.5);
    assert.equal(b.emit, false);
    const c = throttleLiveLevel(a.at, a.at + 70, 0.987);
    assert.equal(c.emit, true);
    assert.equal(c.value, 0.99);
  });

  it("guards throttleLiveLevel against non-finite values and backwards clock jumps", () => {
    const nanLevel = throttleLiveLevel(0, 100, Number.NaN);
    assert.equal(nanLevel.emit, true);
    assert.equal(nanLevel.value, 0);

    const infLevel = throttleLiveLevel(0, 100, Number.POSITIVE_INFINITY);
    assert.equal(infLevel.emit, true);
    assert.equal(infLevel.value, 0);

    const badNow = throttleLiveLevel(100, Number.NaN, 0.5);
    assert.equal(badNow.emit, false);
    assert.equal(badNow.at, 100);

    const backwardsClock = throttleLiveLevel(500, 100, 0.42);
    assert.equal(backwardsClock.emit, true);
    assert.equal(backwardsClock.value, 0.42);
    assert.equal(backwardsClock.at, 100);
  });

it("enforces strict boolean muted and normalizes -0 in throttleLiveLevel (Cycle 673)", () => {
    assert.equal(phaseToUiAttr("listening", "yes" as unknown as boolean), "listening");
    assert.equal(phaseToLabel("listening", 1 as unknown as boolean), "Listening");
    const negZero = throttleLiveLevel(-0, -0, -0);
    assert.equal(negZero.emit, true);
    assert.equal(Object.is(negZero.value, 0), true);
    assert.equal(Object.is(negZero.at, 0), true);
  });
  it("keeps uiAttr aligned with connecting/reconnecting when muted (Cycle 693)", () => {
    assert.equal(phaseToUiAttr("connecting", true), "connecting");
    assert.equal(phaseToUiAttr("reconnecting", true), "connecting");
    assert.equal(phaseToLabel("connecting", true), "Connecting");
    assert.equal(phaseToLabel("reconnecting", true), "Connecting");
  });

  it("returns frozen throttleLiveLevel snapshots across all branches (Cycle 708)", () => {
    const first = throttleLiveLevel(0, 1000, 0.5);
    const suppressed = throttleLiveLevel(1000, 1020, 0.6);
    const invalidNow = throttleLiveLevel(1000, Number.NaN, 0.7);
    assert.equal(Object.isFrozen(first), true);
    assert.equal(Object.isFrozen(suppressed), true);
    assert.equal(Object.isFrozen(invalidNow), true);
  });
});
