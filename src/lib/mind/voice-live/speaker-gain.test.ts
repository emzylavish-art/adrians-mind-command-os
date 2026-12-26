import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LiveSpeakerGain, readStoredVolume, writeStoredVolume, SPEAKER_VOLUME_KEY , MAX_QUEUED_SPEAKER_SOURCES, MAX_SPEAKER_BASE64_CHARS } from "./speaker-gain.ts";
import { sharedAudioOutput } from "../voice/audio-output.ts";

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
    mem.set(SPEAKER_VOLUME_KEY, "");
    assert.equal(readStoredVolume(storage), 1);
    mem.set(SPEAKER_VOLUME_KEY, "   \t\n ");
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

  it("schedules concurrent PCM16 deltas sequentially without overlap and resets schedule on interrupt()", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    const startTimes: Array<number | undefined> = [];
    const activeSources: Array<{ onended: null | (() => void) }> = [];
    let currentTime = 1.0;

    class ScheduledAudioContext {
      state: AudioContextState = "running";
      destination = {};
      get currentTime() {
        return currentTime;
      }
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
      createBuffer(_ch: number, len: number, sr: number) {
        const data = new Float32Array(len);
        return { duration: len / sr, getChannelData: () => data };
      }
      createBufferSource() {
        const src = {
          buffer: null as unknown,
          onended: null as null | (() => void),
          connect() {},
          disconnect() {},
          start(when?: number) {
            startTimes.push(when);
            activeSources.push(src);
          },
          stop() {},
        };
        return src;
      }
      async close() {
        this.state = "closed";
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = ScheduledAudioContext;
    try {
      const sp = new LiveSpeakerGain(1);
      // 2400 samples @ 24 kHz = 0.1 s per chunk
      const pcm = Buffer.from(new Int16Array(2400).buffer).toString("base64");

      const p1 = sp.playPcm16Base64(pcm, 24_000);
      const p2 = sp.playPcm16Base64(pcm, 24_000);
      await Promise.resolve();
      assert.equal(startTimes.length, 2);
      assert.ok(Math.abs(startTimes[0]! - 1.0) < 1e-6);
      assert.ok(Math.abs(startTimes[1]! - 1.1) < 1e-6);

      // Barge-in interrupt resets nextStartTime so next reply starts immediately at currentTime (1.05), not stale 1.2
      sp.interrupt();
      await Promise.all([p1, p2]);
      currentTime = 1.05;
      const p3 = sp.playPcm16Base64(pcm, 24_000);
      await Promise.resolve();
      assert.equal(startTimes.length, 3);
      assert.ok(Math.abs(startTimes[2]! - 1.05) < 1e-6);

      // Natural drain resets nextStartTime so a later chunk starts at new currentTime
      activeSources[2]!.onended?.();
      await p3;
      currentTime = 2.5;
      const p4 = sp.playPcm16Base64(pcm, 24_000);
      await Promise.resolve();
      assert.equal(startTimes.length, 4);
      assert.ok(Math.abs(startTimes[3]! - 2.5) < 1e-6);
      activeSources[3]!.onended?.();
      await p4;

      sp.dispose();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("closes newly created AudioContext if createGain() throws during ensure()", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let closedCount = 0;

    class FailingGainContext {
      state: AudioContextState = "running";
      destination = {};
      createGain() {
        throw new Error("createGain failed");
      }
      async close() {
        closedCount++;
        this.state = "closed";
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = FailingGainContext;
    try {
      const sp = new LiveSpeakerGain(1);
      const pcm = Buffer.from(new Int16Array([100, -100]).buffer).toString("base64");
      await assert.rejects(() => sp.playPcm16Base64(pcm), /createGain failed/);
      assert.equal(closedCount, 1);
      sp.dispose();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("resets nextStartTime, disconnects stale gain, and resolves pending sources when AudioContext closes externally (cycle 621)", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    const contexts: FakeExternalCloseCtx[] = [];
    let gainDisconnects = 0;
    const startTimesByCtx: number[][] = [];

    class FakeExternalCloseCtx {
      state: AudioContextState = "running";
      currentTime: number;
      destination = {};
      idx: number;
      sources: Array<{ onended: null | (() => void); stopped: boolean }> = [];
      constructor() {
        this.idx = contexts.length;
        this.currentTime = this.idx === 0 ? 120.5 : 0.25;
        contexts.push(this);
        startTimesByCtx.push([]);
      }
      createGain() {
        return {
          gain: { value: 1 },
          connect() {},
          disconnect() {
            gainDisconnects++;
          },
        };
      }
      createBuffer(_ch: number, len: number, sr: number) {
        const data = new Float32Array(len);
        return { duration: len / sr, getChannelData: () => data };
      }
      createBufferSource() {
        const src = {
          buffer: null as unknown,
          onended: null as null | (() => void),
          stopped: false,
          connect() {},
          disconnect() {},
          start: (when = 0) => {
            startTimesByCtx[this.idx]!.push(when);
          },
          stop() {
            src.stopped = true;
          },
        };
        this.sources.push(src);
        return src;
      }
      async close() {
        this.state = "closed";
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = FakeExternalCloseCtx;
    try {
      const sp = new LiveSpeakerGain(1);
      const pcm = Buffer.from(new Int16Array(2400).buffer).toString("base64"); // 0.1 s @ 24 kHz

      // Start playback on context 0 (currentTime = 120.5 -> nextStartTime = 120.6)
      const pOld = sp.playPcm16Base64(pcm, 24_000);
      await Promise.resolve();
      assert.equal(contexts.length, 1);
      assert.equal(sp.isPlaying, true);
      assert.ok(Math.abs(startTimesByCtx[0]![0]! - 120.5) < 1e-6);

      // Simulate browser/OS externally closing context 0 while playback is in flight
      contexts[0]!.state = "closed";

      // Next playback must construct context 1, resolve pOld, disconnect old gain,
      // and schedule immediately at context 1's currentTime (0.25), NOT stale 120.6.
      const pNew = sp.playPcm16Base64(pcm, 24_000);
      await pOld;
      assert.equal(contexts.length, 2);
      assert.equal(contexts[0]!.sources[0]!.stopped, true);
      assert.equal(gainDisconnects, 1);
      assert.equal(startTimesByCtx[1]!.length, 1);
      assert.ok(
        Math.abs(startTimesByCtx[1]![0]! - 0.25) < 1e-6,
        `expected immediate start at 0.25 on fresh ctx, got ${startTimesByCtx[1]![0]}`,
      );

      contexts[1]!.sources[0]!.onended?.();
      await pNew;
      assert.equal(sp.isPlaying, false);
      sp.dispose();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("isolates throwing sharedAudioOutput.interrupt() during dispose() and synchronous ctx.resume() throws (cycle 662)", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    const origSharedInterrupt = sharedAudioOutput.interrupt.bind(sharedAudioOutput);
    let gainDisconnected = false;
    let ctxClosed = false;
    let started = 0;
    class FakeSyncThrowResumeCtx {
      state = "suspended";
      currentTime = 0;
      destination = {};
      resume() {
        throw new Error("sync resume boom");
      }
      createGain() {
        return {
          gain: { value: 1 },
          connect() {},
          disconnect() {
            gainDisconnected = true;
          },
        };
      }
      createBuffer(_ch: number, len: number, sr: number) {
        const data = new Float32Array(len);
        return { duration: len / sr, getChannelData: () => data };
      }
      createBufferSource() {
        const src = {
          buffer: null as unknown,
          onended: null as null | (() => void),
          connect() {},
          disconnect() {},
          start() {
            started += 1;
            queueMicrotask(() => src.onended?.());
          },
          stop() {},
        };
        return src;
      }
      async close() {
        ctxClosed = true;
        this.state = "closed";
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = FakeSyncThrowResumeCtx;
    (sharedAudioOutput as { interrupt: () => void }).interrupt = () => {
      throw new Error("sharedAudioOutput boom");
    };
    try {
      const sp = new LiveSpeakerGain(1);
      const pcm = Buffer.from(new Int16Array(120).buffer).toString("base64");
      await sp.playPcm16Base64(pcm, 24_000);
      assert.equal(started, 1);
      assert.doesNotThrow(() => sp.dispose());
      assert.equal(gainDisconnected, true);
      assert.equal(ctxClosed, true);
    } finally {
      (sharedAudioOutput as { interrupt: () => void }).interrupt = origSharedInterrupt;
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

it("normalizes -0 volumes and isolates hostile GainNode setters and sync/non-Promise close() (Cycle 673)", async () => {
    assert.equal(Object.is(writeStoredVolume(-0, null), 0), true);
    assert.equal(
      Object.is(readStoredVolume({ getItem: () => "-0" }), 0),
      true,
    );
    assert.equal(
      readStoredVolume({ getItem: () => 123 as unknown as string }),
      1,
    );

    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    class HostileGainAndCloseCtx {
      state: AudioContextState = "running";
      destination = {};
      createGain() {
        let ready = false;
        return {
          gain: {
            set value(_v: number) {
              if (ready) throw new Error("gain setter boom");
              ready = true;
            },
          },
          connect() {},
          disconnect() {},
        };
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
          disconnect() {},
          start() {
            this.onended?.();
          },
          stop() {},
        };
      }
      close() {
        this.state = "closed";
        return undefined as unknown as Promise<void>;
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = HostileGainAndCloseCtx;
    try {
      const sp = new LiveSpeakerGain(-0);
      assert.equal(Object.is(sp.volumeLevel, 0), true);
      const pcm = Buffer.from(new Int16Array([100, -100]).buffer).toString("base64");
      await sp.playPcm16Base64(pcm);
      assert.doesNotThrow(() => sp.setMuted(true));
      assert.doesNotThrow(() => sp.setMuted(false));
      assert.doesNotThrow(() => sp.setVolume(0.5));
      assert.doesNotThrow(() => sp.dispose());
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("guards hostile ctx.state getter and clears dead context closed during resume (cycle 690)", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let ctxCount = 0;

    class ClosedDuringResumeCtx {
      private _state: AudioContextState = "suspended";
      private reads = 0;
      destination = {};
      constructor() {
        ctxCount += 1;
      }
      get state(): AudioContextState {
        this.reads += 1;
        // 1st read in playPcm16Base64 sees "suspended", resume() closes it,
        // 2nd read throws on ctx #1 to test hostile getter handling.
        if (ctxCount === 1 && this.reads >= 2) {
          throw new Error("ctx.state getter boom");
        }
        return this._state;
      }
      async resume() {
        this._state = "closed";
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
          disconnect() {},
          start() {
            this.onended?.();
          },
          stop() {},
        };
      }
      close() {
        this._state = "closed";
        return Promise.resolve();
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = ClosedDuringResumeCtx;
    try {
      const sp = new LiveSpeakerGain(1);
      const pcm = Buffer.from(new Int16Array([100, -100]).buffer).toString("base64");
      // ctx #1 throws on state after resume -> treated as closed, clears dead context cleanly
      await sp.playPcm16Base64(pcm);
      assert.equal(sp.isPlaying, false);
      // Next call recreates fresh context (ctx #2) instead of reusing dead ctx #1
      await sp.playPcm16Base64(pcm);
      assert.equal(ctxCount, 2);
      assert.equal(sp.isPlaying, false);
      sp.dispose();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("isolates hostile source.onended setter during interrupt() and single-reads storage/close methods (cycle 707)", async () => {
    let getItemReads = 0;
    const flippingStorage = {
      get getItem() {
        getItemReads++;
        return getItemReads === 1 ? () => "0.4" : () => "0.9";
      },
    } as unknown as Pick<Storage, "getItem">;
    assert.equal(readStoredVolume(flippingStorage), 0.4);
    assert.equal(getItemReads, 1);

    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let closeReads = 0;
    let secondStopped = false;
    let sourceIdx = 0;
    class HostileSourceCtx {
      state = "running";
      currentTime = 0;
      destination = {};
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
      createBuffer(_ch: number, len: number) {
        const data = new Float32Array(len);
        return { duration: 0.1, getChannelData: () => data };
      }
      createBufferSource() {
        const id = ++sourceIdx;
        return {
          buffer: null as unknown,
          set onended(fn: (() => void) | null) {
            if (id === 1 && fn === null) throw new Error("onended setter boom");
          },
          connect() {},
          disconnect() {},
          start() {},
          stop() {
            if (id === 2) secondStopped = true;
          },
        };
      }
      get close() {
        closeReads++;
        return closeReads === 1
          ? () => {
              this.state = "closed";
              return Promise.resolve();
            }
          : () => {
              throw new Error("double-read close");
            };
      }
    }
    (globalThis as { AudioContext?: unknown }).AudioContext = HostileSourceCtx;
    try {
      const sp = new LiveSpeakerGain(1);
      const pcm = Buffer.from(new Int16Array([100, -100]).buffer).toString("base64");
      const p1 = sp.playPcm16Base64(pcm);
      const p2 = sp.playPcm16Base64(pcm);
      await Promise.resolve();
      assert.doesNotThrow(() => sp.interrupt());
      await Promise.all([p1, p2]);
      assert.equal(secondStopped, true);
      assert.equal(sp.isPlaying, false);
      assert.doesNotThrow(() => sp.dispose());
      assert.equal(closeReads, 1);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("drops oversized base64 deltas, caps queued sources, isolates throwing onended setter, and preserves nextStartTime reset on sync onended (cycle 747)", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let createBufferCalls = 0;
    const startTimes: number[] = [];
    let mode: "sync-end" | "hostile-onended" | "hold" = "sync-end";

    class Cycle747Ctx {
      state: AudioContextState = "running";
      currentTime = 1.0;
      destination = {};
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
      createBuffer(_ch: number, len: number) {
        createBufferCalls++;
        const data = new Float32Array(len);
        return { duration: 0.5, getChannelData: () => data };
      }
      createBufferSource() {
        let onendedFn: (() => void) | null = null;
        return {
          buffer: null as unknown,
          set onended(fn: (() => void) | null) {
            if (mode === "hostile-onended" && fn !== null) {
              throw new Error("hostile onended setter");
            }
            onendedFn = fn;
          },
          get onended() {
            return onendedFn;
          },
          connect() {},
          disconnect() {},
          start(when?: number) {
            if (typeof when === "number") startTimes.push(when);
            if (mode === "sync-end") {
              onendedFn?.();
            }
          },
          stop() {},
        };
      }
      close() {
        this.state = "closed";
        return Promise.resolve();
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = Cycle747Ctx;
    try {
      const sp = new LiveSpeakerGain(1);
      const pcm = Buffer.from(new Int16Array([100, -100]).buffer).toString("base64");

      // 1. Oversized base64 string dropped before decodeBase64 / createBuffer
      await sp.playPcm16Base64("A".repeat(MAX_SPEAKER_BASE64_CHARS + 4));
      assert.equal(createBufferCalls, 0);
      assert.equal(sp.isPlaying, false);

      // 2. Synchronous onended inside source.start() resets nextStartTime to 0 so next chunk starts at currentTime (1.0), not 1.5
      mode = "sync-end";
      await sp.playPcm16Base64(pcm);
      assert.equal(sp.isPlaying, false);
      await sp.playPcm16Base64(pcm);
      assert.deepEqual(startTimes, [1.0, 1.0]);

      // 3. Hostile throwing source.onended setter resolves cleanly and does not leak isPlaying
      mode = "hostile-onended";
      await sp.playPcm16Base64(pcm);
      assert.equal(sp.isPlaying, false);

      // 4. Queued sources are capped at MAX_QUEUED_SPEAKER_SOURCES
      mode = "hold";
      const beforeCap = createBufferCalls;
      const pending: Promise<void>[] = [];
      for (let i = 0; i < MAX_QUEUED_SPEAKER_SOURCES + 5; i++) {
        pending.push(sp.playPcm16Base64(pcm));
      }
      await Promise.resolve();
      assert.equal(createBufferCalls - beforeCap, MAX_QUEUED_SPEAKER_SOURCES);
      sp.interrupt();
      await Promise.all(pending);
      assert.equal(sp.isPlaying, false);
      sp.dispose();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });
  it("bounds readStoredVolume string length and requires strict boolean true for setMuted (Cycle 761)", () => {
    const oversizedStorage = {
      getItem: () => " ".repeat(MAX_STORED_VOLUME_CHARS) + "0.2",
    };
    assert.equal(readStoredVolume(oversizedStorage), 1);

    const sp = new LiveSpeakerGain(0.8);
    sp.setMuted("false" as unknown as boolean);
    assert.equal(sp.isMuted, false);
    sp.setMuted(1 as unknown as boolean);
    assert.equal(sp.isMuted, false);
    sp.setMuted(true);
    assert.equal(sp.isMuted, true);
    sp.setMuted(false);
    assert.equal(sp.isMuted, false);
    sp.dispose();
  });
});
