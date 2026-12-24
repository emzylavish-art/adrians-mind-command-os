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

describe("LiveSpeakerGain sample-rate propagation and barge-in hardening", () => {
  it("creates AudioBuffers at the caller sample rate (8 kHz, 16 kHz) and defaults to 24 kHz", async () => {
    const seenRates: number[] = [];
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    class FakeAudioContext {
      state = "running";
      destination = {};
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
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
          disconnect() {},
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

  it("resolves pending playback promises on barge-in interrupt() and aborts if interrupted during resume()", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let resolveResume!: () => void;
    let startedSources = 0;
    let stoppedSources = 0;
    let disconnectedSources = 0;

    class FakeAudioContext {
      state: AudioContextState = "suspended";
      destination = {};
      resume() {
        return new Promise<void>((r) => {
          resolveResume = () => {
            this.state = "running";
            r();
          };
        });
      }
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
      createBuffer(_ch: number, len: number) {
        const data = new Float32Array(len);
        return { getChannelData: () => data };
      }
      createBufferSource() {
        return {
          buffer: null as unknown,
          onended: null as null | (() => void),
          connect() {},
          disconnect() {
            disconnectedSources++;
          },
          start() {
            startedSources++;
            // Intentionally never fires onended on its own — must resolve via interrupt().
          },
          stop() {
            stoppedSources++;
          },
        };
      }
      async close() {
        this.state = "closed";
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
    try {
      const sp = new LiveSpeakerGain(1);
      const pcm = Buffer.from(new Int16Array([500, -500, 500, -500]).buffer).toString("base64");

      // 1. interrupt() while ctx.resume() is pending prevents starting any source or leaving isPlaying=true.
      const p1 = sp.playPcm16Base64(pcm);
      sp.interrupt();
      resolveResume();
      await p1;
      assert.equal(startedSources, 0);
      assert.equal(sp.isPlaying, false);

      // 2. interrupt() during active playback stops/disconnects source AND resolves awaited promise.
      const p2 = sp.playPcm16Base64(pcm);
      await Promise.resolve();
      assert.equal(startedSources, 1);
      assert.equal(sp.isPlaying, true);
      sp.interrupt();
      await p2; // Would hang forever before Cycle 504 fix.
      assert.equal(stoppedSources, 1);
      assert.equal(disconnectedSources, 1);
      assert.equal(sp.isPlaying, false);

      sp.dispose();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("cleans up source and resets isPlaying when source.start() throws", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let disconnected = 0;

    class ThrowingStartContext {
      state: AudioContextState = "running";
      destination = {};
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
      createBuffer(_ch: number, len: number) {
        const data = new Float32Array(len);
        return { getChannelData: () => data };
      }
      createBufferSource() {
        return {
          buffer: null as unknown,
          onended: null as null | (() => void),
          connect() {},
          disconnect() {
            disconnected++;
          },
          start() {
            throw new Error("InvalidStateError");
          },
          stop() {},
        };
      }
      async close() {
        this.state = "closed";
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = ThrowingStartContext;
    try {
      const sp = new LiveSpeakerGain(1);
      const pcm = Buffer.from(new Int16Array([100, -100]).buffer).toString("base64");
      await sp.playPcm16Base64(pcm);
      assert.equal(sp.isPlaying, false);
      assert.equal(disconnected, 1);
      sp.dispose();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("ignores malformed base64 frames and clamps out-of-range sample rates to 24 kHz", async () => {
    const seenRates: number[] = [];
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    class FakeAudioContext {
      state = "running";
      destination = {};
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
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
          disconnect() {},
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
      const pcm = Buffer.from(new Int16Array([100, -100]).buffer).toString("base64");
      // Malformed base64 must not throw or create an AudioBuffer
      await sp.playPcm16Base64("!!!not-valid-base64!!!");
      await sp.playPcm16Base64(null as unknown as string);
      assert.equal(seenRates.length, 0);
      assert.equal(sp.isPlaying, false);
      // Sample rates > 384 kHz or < 8 kHz fall back to 24 kHz
      await sp.playPcm16Base64(pcm, 1_000_000);
      await sp.playPcm16Base64(pcm, 4_000);
      await sp.playPcm16Base64(pcm, 384_000);
      assert.deepEqual(seenRates, [24_000, 24_000, 384_000]);
      sp.dispose();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });
});
