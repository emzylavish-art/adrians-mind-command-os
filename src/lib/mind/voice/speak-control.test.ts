import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SharedAudioOutput } from "./audio-output.ts";
import { interruptMessageSpeak, shouldIgnoreSpeakResult } from "./speak-control.ts";

describe("speak cutoff control", () => {
  it("aborts the TTS controller, cancels speechSynthesis, and interrupts shared audio", () => {
    const out = new SharedAudioOutput();
    const abort = new AbortController();
    let cancelled = false;
    interruptMessageSpeak({
      sharedAudio: out,
      abortSpeak: abort,
      speechSynthesis: {
        cancel: () => {
          cancelled = true;
        },
      },
    });
    assert.equal(abort.signal.aborted, true);
    assert.equal(cancelled, true);
    assert.equal(out.isPlaying, false);
  });

  it("completes cleanup without throwing when speechSynthesis or sharedAudio.interrupt throws", () => {
    const abort = new AbortController();
    let interruptCalled = false;
    assert.doesNotThrow(() => {
      interruptMessageSpeak({
        sharedAudio: {
          interrupt: () => {
            interruptCalled = true;
            throw new Error("speaker teardown failed");
          },
        },
        abortSpeak: abort,
        speechSynthesis: {
          cancel: () => {
            throw new Error("speechSynthesis unavailable");
          },
        },
      });
    });
    assert.equal(abort.signal.aborted, true);
    assert.equal(interruptCalled, true);
  });

  it("drops stale Speak results after a newer generation or abort", () => {
    assert.equal(shouldIgnoreSpeakResult(1, 2, false), true);
    assert.equal(shouldIgnoreSpeakResult(2, 2, true), true);
    assert.equal(shouldIgnoreSpeakResult(2, 2, false), false);
  });

  it("fails closed on non-finite or negative generations", () => {
    assert.equal(shouldIgnoreSpeakResult(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, false), true);
    assert.equal(shouldIgnoreSpeakResult(Number.NaN, Number.NaN, false), true);
    assert.equal(shouldIgnoreSpeakResult(-1, -1, false), true);
    assert.equal(shouldIgnoreSpeakResult(0, 0, false), false);
  });
});
