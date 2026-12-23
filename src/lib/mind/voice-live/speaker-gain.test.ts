import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LiveSpeakerGain, readStoredVolume, writeStoredVolume, SPEAKER_VOLUME_KEY } from "./speaker-gain.ts";

describe("speaker-gain volume store", () => {
  it("clamps and recovers corrupted stored volume", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    assert.equal(readStoredVolume(null), 1);
    assert.equal(readStoredVolume(storage), 1);
    mem.set(SPEAKER_VOLUME_KEY, "not-a-number");
    assert.equal(readStoredVolume(storage), 1);
    mem.set(SPEAKER_VOLUME_KEY, "NaN");
    assert.equal(readStoredVolume(storage), 1);
    mem.set(SPEAKER_VOLUME_KEY, "2.5");
    assert.equal(readStoredVolume(storage), 1);
    mem.set(SPEAKER_VOLUME_KEY, "-0.4");
    assert.equal(readStoredVolume(storage), 0);
    assert.equal(writeStoredVolume(0.42, storage), 0.42);
    assert.equal(readStoredVolume(storage), 0.42);
    assert.equal(writeStoredVolume(Number.NaN, storage), 1);
    assert.equal(writeStoredVolume(99, storage), 1);
  });
});

describe("LiveSpeakerGain sample-rate propagation", () => {
  it("creates AudioBuffers at the caller sample rate (8 kHz, 16 kHz) and defaults to 24 kHz", async () => {
    const seenRates: number[] = [];
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    class FakeAudioContext {
      state = "running";
      destination = {};
      createGain() {
        return { gain: { value: 1 }, connect() {} };
      }
      createBuffer(_ch: number, len: number, sr: number) {
        seenRates.push(sr);
        const data = new Float32Array(len);
        return { getChannelData: () => data };
      }
      createBufferSource() {
        const src = {
          buffer: null as unknown,
          onended: null as null | (() => void),
          connect() {},
          start() {
            queueMicrotask(() => src.onended?.());
          },
          stop() {},
        };
        return src;
      }
      async close() {
        this.state = "closed";
      }
    }
    (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
    try {
      const sp = new LiveSpeakerGain(1);
      const pcm = Buffer.from(new Int16Array([0, 1000, -1000, 0]).buffer).toString("base64");
      await sp.playPcm16Base64(pcm);
      await sp.playPcm16Base64(pcm, 16_000);
      await sp.playPcm16Base64(pcm, 8_000);
      await sp.playPcm16Base64(pcm, Number.NaN);
      assert.deepEqual(seenRates, [24_000, 16_000, 8_000, 24_000]);
      sp.dispose();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });
});
