import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLivePlayback } from "./playback.ts";
import { LiveSpeakerGain } from "./speaker-gain.ts";

describe("voice-live playback", () => {
  it("delegates playDeltaBase64, interrupt, reset, isPlaying, and dispose to speaker", async () => {
    const calls: string[] = [];
    let playing = false;
    const fakeSpeaker = {
      get isPlaying() {
        return playing;
      },
      async playPcm16Base64(b64: string, sampleRate?: number) {
        calls.push(`play:${b64}:${sampleRate ?? "default"}`);
        playing = true;
      },
      interrupt() {
        calls.push("interrupt");
        playing = false;
      },
      dispose() {
        calls.push("dispose");
        playing = false;
      },
    } as unknown as LiveSpeakerGain;

    const pb = createLivePlayback(fakeSpeaker);
    assert.equal(pb.speaker, fakeSpeaker);
    assert.equal(pb.isPlaying, false);

    await pb.playDeltaBase64("AAAA", 16000);
    assert.equal(pb.isPlaying, true);

    pb.interrupt();
    assert.equal(pb.isPlaying, false);

    await pb.playDeltaBase64("BBBB");
    assert.equal(pb.isPlaying, true);

    pb.reset();
    assert.equal(pb.isPlaying, false);

    pb.dispose?.();
    assert.deepEqual(calls, ["play:AAAA:16000", "interrupt", "play:BBBB:default", "interrupt", "dispose"]);
  });

  it("ignores empty, whitespace-only, or non-string base64 deltas", async () => {
    let playCount = 0;
    const fakeSpeaker = {
      isPlaying: false,
      async playPcm16Base64() {
        playCount += 1;
      },
      interrupt() {},
      dispose() {},
    } as unknown as LiveSpeakerGain;

    const pb = createLivePlayback(fakeSpeaker);
    await pb.playDeltaBase64("");
    await pb.playDeltaBase64("   \n\t  ");
    await pb.playDeltaBase64(null as unknown as string);
    assert.equal(playCount, 0);
  });

  it("survives localStorage SecurityError when creating default speaker", () => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError: storage blocked");
      },
    });
    try {
      const pb = createLivePlayback();
      assert.equal(pb.isPlaying, false);
      assert.equal(typeof pb.dispose, "function");
      pb.dispose?.();
    } finally {
      if (desc) {
        Object.defineProperty(globalThis, "localStorage", desc);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  });
});
