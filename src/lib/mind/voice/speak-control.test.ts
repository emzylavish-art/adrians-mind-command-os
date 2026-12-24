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

  it("drops stale Speak results after a newer generation or abort", () => {
    assert.equal(shouldIgnoreSpeakResult(1, 2, false), true);
    assert.equal(shouldIgnoreSpeakResult(2, 2, true), true);
    assert.equal(shouldIgnoreSpeakResult(2, 2, false), false);
  });
});

it("reports a throwing browser cancellation, attempts the other stops, and clears only after retry", async () => {
  const { isMessageSpeechStopUnconfirmed, speakTurn } = await import("./speak-control.ts");
  const out = new SharedAudioOutput();
  let canceled = 0, aborted = 0, stopped = 0, throws = true;
  const original = out.interrupt.bind(out);
  out.interrupt = () => { stopped++; return original(); };
  const controller = { abort() { aborted++; } } as unknown as AbortController;
  const synth = { cancel() { canceled++; if (throws) throw new Error("fixture"); } };
  const session = speakTurn.start(); speakTurn.endTurn("hello"); const token = speakTurn.speak(session);
  assert.equal(interruptMessageSpeak({ sharedAudio: out, abortSpeak: controller, speechSynthesis: synth }), false);
  assert.deepEqual([aborted, canceled, stopped], [1, 1, 1]);
  assert.equal(isMessageSpeechStopUnconfirmed(), true); assert.equal(speakTurn.acceptAudio(token!), false);
  assert.equal(interruptMessageSpeak({ sharedAudio: out, speechSynthesis: null }), false);
  throws = false;
  assert.equal(interruptMessageSpeak({ sharedAudio: out, speechSynthesis: synth }), true);
  assert.equal(isMessageSpeechStopUnconfirmed(), false);
});

it("tracks direct browser cancellation until another cancellation request succeeds", async () => {
  const { cancelBrowserSpeech, isMessageSpeechStopUnconfirmed } = await import("./speak-control.ts");
  assert.equal(cancelBrowserSpeech({ cancel() { throw new Error("fixture"); } }), false);
  assert.equal(isMessageSpeechStopUnconfirmed(), true);
  assert.equal(cancelBrowserSpeech(null), false);
  assert.equal(cancelBrowserSpeech({ cancel() {} }), true);
  assert.equal(isMessageSpeechStopUnconfirmed(), false);
});
