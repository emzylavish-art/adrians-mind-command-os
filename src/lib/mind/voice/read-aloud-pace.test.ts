import assert from "node:assert/strict";
import test from "node:test";
import { readSavedSpeechPace, speakWithBrowser } from "./stage-routing.ts";

test("existing account pace reaches browser speech without changing storage", async () => {
  for (const [value, expected] of [["slow", 0.85], ["natural", 1], ["brisk", 1.15], [null, 1]] as const) {
    const rate = readSavedSpeechPace({ getItem: () => value });
    let receivedRate = 0;
    const utterance = { rate: 0, volume: 0, onend: null as (() => void) | null, onerror: null };
    await speakWithBrowser({
      text: "A response", signal: new AbortController().signal, rate,
      makeUtterance: () => utterance as unknown as SpeechSynthesisUtterance,
      synthesis: { speak: (item) => { receivedRate = item.rate; utterance.onend?.(); }, cancel: () => {} },
    });
    assert.equal(receivedRate, expected);
  }
  assert.equal(readSavedSpeechPace({ getItem: () => { throw new Error("blocked"); } }), 1);
});

test("browser speech receives requested playback rates up to three times", async () => {
  for (const rate of [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
    const utterance = { rate: 0, volume: 0, onend: null as (() => void) | null, onerror: null };
    await speakWithBrowser({ text: "hello", signal: new AbortController().signal, rate,
      makeUtterance: () => utterance as unknown as SpeechSynthesisUtterance,
      synthesis: { speak: () => utterance.onend?.(), cancel: () => {} },
    });
    assert.equal(utterance.rate, rate);
  }
});

test("browser cancellation failure settles as unconfirmed instead of hanging", async () => {
  const controller = new AbortController();
  const utterance = { rate: 0, volume: 0, onend: null as (() => void) | null, onerror: null as (() => void) | null };
  const pending = speakWithBrowser({ text: "hello", signal: controller.signal,
    makeUtterance: () => utterance as unknown as SpeechSynthesisUtterance,
    synthesis: { speak: () => {}, cancel: () => { throw new Error("device error"); } },
  });
  controller.abort();
  await assert.rejects(pending, (error: Error) => error.name === "SpeechCancellationUnconfirmed" && /could not be confirmed/.test(error.message));
  assert.equal(utterance.onend, null);
  assert.equal(utterance.onerror, null);
});
