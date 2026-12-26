import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bufferToBase64, LiveMicStream , MAX_MIC_FRAME_SAMPLES, MAX_MIC_PCM_BYTES } from "./mic-stream.ts";

type FakeTrack = {
  readyState: "live" | "ended";
  stopped: boolean;
  listeners: Map<string, Set<() => void>>;
  stop: () => void;
  addEventListener: (ev: string, fn: () => void) => void;
  removeEventListener: (ev: string, fn: () => void) => void;
  emitEnded: () => void;
};

function makeFakeTrack(): FakeTrack {
  const listeners = new Map<string, Set<() => void>>();
  const track: FakeTrack = {
    readyState: "live",
    stopped: false,
    listeners,
    stop() {
      track.stopped = true;
      track.readyState = "ended";
    },
    addEventListener(ev: string, fn: () => void) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    },
    removeEventListener(ev: string, fn: () => void) {
      listeners.get(ev)?.delete(fn);
    },
    emitEnded() {
      track.readyState = "ended";
      for (const fn of [...(listeners.get("ended") ?? [])]) fn();
    },
  };
  return track;
}

function makeFakeStream(track: FakeTrack): MediaStream {
  return { getTracks: () => [track] } as unknown as MediaStream;
}

describe("LiveMicStream lifecycle and teardown hardening", () => {
  it("deduplicates concurrent start() calls and releases tracks when stop() races getUserMedia", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let ctxCount = 0;
    let closedCount = 0;
    let disconnectedNodes = 0;

    class FakeAudioContext {
      state: AudioContextState = "running";
      sampleRate = 48_000;
      destination = {};
      constructor() {
        ctxCount++;
      }
      createMediaStreamSource() {
        return {
          connect() {},
          disconnect() {
            disconnectedNodes++;
          },
        };
      }
      createScriptProcessor() {
        return {
          onaudioprocess: null as null | ((ev: unknown) => void),
          connect() {},
          disconnect() {
            disconnectedNodes++;
          },
        };
      }
      createGain() {
        return {
          gain: { value: 1 },
          connect() {},
          disconnect() {
            disconnectedNodes++;
          },
        };
      }
      async close() {
        this.state = "closed";
        closedCount++;
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
    try {
      // 1. Concurrent start() only invokes getUserMedia once.
      let gumCalls = 0;
      let resolveGum!: (s: MediaStream) => void;
      const track1 = makeFakeTrack();
      const mic1 = new LiveMicStream(
        {},
        {
          sampleRate: 24_000,
          getUserMediaImpl: () => {
            gumCalls++;
            return new Promise<MediaStream>((r) => {
              resolveGum = r;
            });
          },
        },
      );
      const p1 = mic1.start();
      const p2 = mic1.start();
      assert.equal(gumCalls, 1);
      resolveGum(makeFakeStream(track1));
      await Promise.all([p1, p2]);
      assert.equal(mic1.isRunning, true);
      assert.equal(ctxCount, 1);
      mic1.stop();
      assert.equal(mic1.isRunning, false);
      assert.equal(track1.stopped, true);
      assert.equal(closedCount, 1);
      assert.equal(disconnectedNodes, 3); // processor + source + silentGain

      // 2. stop() called while getUserMedia is pending immediately stops the track on resolution.
      let resolveGum2!: (s: MediaStream) => void;
      const track2 = makeFakeTrack();
      const mic2 = new LiveMicStream(
        {},
        {
          getUserMediaImpl: () =>
            new Promise<MediaStream>((r) => {
              resolveGum2 = r;
            }),
        },
      );
      const p3 = mic2.start();
      mic2.stop();
      resolveGum2(makeFakeStream(track2));
      await p3;
      assert.equal(mic2.isRunning, false);
      assert.equal(track2.stopped, true);
      assert.equal(ctxCount, 1); // Never created AudioContext after cancel
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("stops tracks and closes AudioContext when setup fails or stop() races resume()", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    const errors: unknown[] = [];

    // 1. Missing AudioContext still stops the acquired MediaStream track.
    (globalThis as { AudioContext?: unknown }).AudioContext = undefined;
    try {
      const trackNoCtx = makeFakeTrack();
      const mic = new LiveMicStream(
        { onError: (e) => errors.push(e) },
        { getUserMediaImpl: async () => makeFakeStream(trackNoCtx) },
      );
      await assert.rejects(() => mic.start(), /No AudioContext|no AudioContext/i);
      assert.equal(trackNoCtx.stopped, true);
      assert.equal(mic.isRunning, false);
      assert.equal(errors.length, 1);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }

    // 2. stop() during suspended AudioContext.resume() cleans up both track and context.
    let resolveResume!: () => void;
    let ctxClosed = false;
    class SuspendedAudioContext {
      state: AudioContextState = "suspended";
      sampleRate = 24_000;
      destination = {};
      resume() {
        return new Promise<void>((r) => {
          resolveResume = () => {
            this.state = "running";
            r();
          };
        });
      }
      createMediaStreamSource() {
        throw new Error("should not create source after cancel");
      }
      async close() {
        this.state = "closed";
        ctxClosed = true;
      }
    }
    (globalThis as { AudioContext?: unknown }).AudioContext = SuspendedAudioContext;
    try {
      const trackResume = makeFakeTrack();
      const mic = new LiveMicStream(
        {},
        { getUserMediaImpl: async () => makeFakeStream(trackResume) },
      );
      const startP = mic.start();
      await Promise.resolve();
      await Promise.resolve();
      mic.stop();
      resolveResume();
      await startP;
      assert.equal(mic.isRunning, false);
      assert.equal(trackResume.stopped, true);
      assert.equal(ctxClosed, true);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("handles external track ended events, mute gating, NaN samples, and PCM base64 encoding", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let capturedOnAudioProcess: null | ((ev: { inputBuffer: { getChannelData: (c: number) => Float32Array } }) => void) = null;
    const pcmChunks: ArrayBuffer[] = [];
    const levels: number[] = [];
    const errors: unknown[] = [];

    class FakeAudioContext {
      state: AudioContextState = "running";
      sampleRate = 48_000;
      destination = {};
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        const proc = {
          get onaudioprocess() {
            return capturedOnAudioProcess;
          },
          set onaudioprocess(fn: typeof capturedOnAudioProcess) {
            capturedOnAudioProcess = fn;
          },
          connect() {},
          disconnect() {},
        };
        return proc;
      }
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
      async close() {
        this.state = "closed";
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
    try {
      const track = makeFakeTrack();
      const mic = new LiveMicStream(
        {
          onPcm16: (b) => pcmChunks.push(b),
          onLevel: (l) => levels.push(l),
          onError: (e) => errors.push(e),
        },
        { sampleRate: 24_000, getUserMediaImpl: async () => makeFakeStream(track) },
      );
      await mic.start();
      assert.ok(capturedOnAudioProcess);

      // Unmuted frame: 48k -> 24k downsamples 4 samples to 2 samples (4 bytes), sanitizes NaN -> 0.
      capturedOnAudioProcess({
        inputBuffer: { getChannelData: () => new Float32Array([0.5, 0.25, Number.NaN, -1.0]) },
      });
      assert.equal(pcmChunks.length, 1);
      assert.equal(pcmChunks[0]!.byteLength, 4);
      const view = new DataView(pcmChunks[0]!);
      assert.equal(view.getInt16(0, true), Math.trunc(0.5 * 0x7fff));
      assert.equal(view.getInt16(2, true), 0);
      assert.equal(bufferToBase64(pcmChunks[0]!), Buffer.from(pcmChunks[0]!).toString("base64"));

      // Muted frame does not append PCM.
      mic.setMuted(true);
      capturedOnAudioProcess({
        inputBuffer: { getChannelData: () => new Float32Array([0.5, 0.5, 0.5, 0.5]) },
      });
      assert.equal(pcmChunks.length, 1);

      // External track ended stops stream cleanly and notifies onError once.
      track.emitEnded();
      assert.equal(mic.isRunning, false);
      assert.equal(capturedOnAudioProcess, null);
      assert.equal(errors.length, 1);
      assert.equal((errors[0] as { name?: string }).name, "NotReadableError");
      assert.equal(levels[levels.length - 1], 0);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("rejects non-finite, non-positive, and excessive sample rates in constructor and setSampleRate", () => {
    const badRates = [0, -16_000, Number.NaN, Number.POSITIVE_INFINITY, 1_000_000];
    for (const rate of badRates) {
      const mic = new LiveMicStream({}, { sampleRate: rate });
      assert.equal(mic.targetSampleRate, 24_000);
      mic.setSampleRate(rate);
      assert.equal(mic.targetSampleRate, 24_000);
    }
    const mic = new LiveMicStream({}, { sampleRate: 16_000 });
    assert.equal(mic.targetSampleRate, 16_000);
    mic.setSampleRate(384_000);
    assert.equal(mic.targetSampleRate, 384_000);
    mic.setSampleRate(384_001);
    assert.equal(mic.targetSampleRate, 384_000);
  });

  it("notifies onError when getUserMedia is unavailable and isolates throwing onError callbacks", async () => {
    const origNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      configurable: true,
      writable: true,
    });
    try {
      const errors: unknown[] = [];
      const mic1 = new LiveMicStream({ onError: (e) => errors.push(e) });
      await assert.rejects(() => mic1.start(), /No microphone API/i);
      assert.equal(errors.length, 1);
      assert.equal((errors[0] as { name?: string }).name, "NotFoundError");

      // A throwing onError handler must not mask the original rejection.
      const mic2 = new LiveMicStream({
        onError: () => {
          throw new Error("handler boom");
        },
      });
      await assert.rejects(() => mic2.start(), /No microphone API/i);
    } finally {
      if (origNavigator) {
        Object.defineProperty(globalThis, "navigator", origNavigator);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });

  it("guards onaudioprocess against re-entrant stop() in onLevel and isolates throwing callbacks", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let capturedOnAudioProcess: null | ((ev: { inputBuffer: { getChannelData: (c: number) => Float32Array } }) => void) = null;

    class FakeAudioContext {
      state: AudioContextState = "running";
      sampleRate = 24_000;
      destination = {};
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        return {
          get onaudioprocess() {
            return capturedOnAudioProcess;
          },
          set onaudioprocess(fn: typeof capturedOnAudioProcess) {
            capturedOnAudioProcess = fn;
          },
          connect() {},
          disconnect() {},
        };
      }
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
      async close() {
        this.state = "closed";
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
    try {
      // 1. Re-entrant stop() inside onLevel suppresses PCM16 emission for that frame.
      const pcmAfterStop: ArrayBuffer[] = [];
      let mic1!: LiveMicStream;
      mic1 = new LiveMicStream(
        {
          onLevel: (lvl) => {
            if (lvl > 0) mic1.stop();
          },
          onPcm16: (b) => pcmAfterStop.push(b),
        },
        { sampleRate: 24_000, getUserMediaImpl: async () => makeFakeStream(makeFakeTrack()) },
      );
      await mic1.start();
      assert.ok(capturedOnAudioProcess);
      capturedOnAudioProcess({
        inputBuffer: { getChannelData: () => new Float32Array([0.5, 0.5, 0.5, 0.5]) },
      });
      assert.equal(mic1.isRunning, false);
      assert.equal(pcmAfterStop.length, 0);

      // 2. Throwing onLevel does not drop PCM16 delivery, and throwing onPcm16 does not escape.
      const pcmDelivered: ArrayBuffer[] = [];
      const mic2 = new LiveMicStream(
        {
          onLevel: () => {
            throw new Error("meter boom");
          },
          onPcm16: (b) => {
            pcmDelivered.push(b);
            throw new Error("sink boom");
          },
        },
        { sampleRate: 24_000, getUserMediaImpl: async () => makeFakeStream(makeFakeTrack()) },
      );
      await mic2.start();
      assert.ok(capturedOnAudioProcess);
      assert.doesNotThrow(() => {
        capturedOnAudioProcess!({
          inputBuffer: { getChannelData: () => new Float32Array([0.25, -0.25, 0.5, -0.5]) },
        });
      });
      assert.equal(pcmDelivered.length, 1);
      assert.equal(pcmDelivered[0]!.byteLength, 8);
      mic2.stop();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("releases audio nodes, tracks, and AudioContext before invoking onLevel(0) in stop() (cycle 621)", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    const events: string[] = [];
    const tracks: FakeTrack[] = [];

    class OrderTrackingAudioContext {
      state: AudioContextState = "running";
      sampleRate = 24_000;
      destination = {};
      createMediaStreamSource() {
        return {
          connect() {},
          disconnect() {
            events.push("source.disconnect");
          },
        };
      }
      createScriptProcessor() {
        return {
          onaudioprocess: null as null | ((ev: unknown) => void),
          connect() {},
          disconnect() {
            events.push("processor.disconnect");
          },
        };
      }
      createGain() {
        return {
          gain: { value: 1 },
          connect() {},
          disconnect() {
            events.push("silentGain.disconnect");
          },
        };
      }
      async close() {
        this.state = "closed";
        events.push("ctx.close");
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = OrderTrackingAudioContext;
    try {
      let restarted = false;
      let restartPromise: Promise<void> | null = null;
      let mic!: LiveMicStream;
      mic = new LiveMicStream(
        {
          onLevel: (lvl) => {
            events.push(`onLevel:${lvl}`);
            if (lvl === 0 && !restarted) {
              restarted = true;
              restartPromise = mic.start();
            }
          },
        },
        {
          sampleRate: 24_000,
          getUserMediaImpl: async () => {
            const t = makeFakeTrack();
            tracks.push(t);
            return makeFakeStream(t);
          },
        },
      );

      await mic.start();
      assert.equal(tracks.length, 1);
      mic.stop();

      // Teardown of old resources must precede onLevel(0)
      const levelIdx = events.indexOf("onLevel:0");
      assert.ok(levelIdx > 0, `expected teardown before onLevel:0, got ${JSON.stringify(events)}`);
      assert.ok(events.indexOf("processor.disconnect") < levelIdx);
      assert.ok(events.indexOf("source.disconnect") < levelIdx);
      assert.ok(events.indexOf("silentGain.disconnect") < levelIdx);
      assert.ok(events.indexOf("ctx.close") < levelIdx);
      assert.equal(tracks[0]!.stopped, true);

      // Re-entrant start() triggered inside onLevel(0) must survive with a live second track
      assert.ok(restartPromise);
      await restartPromise;
      assert.equal(mic.isRunning, true);
      assert.equal(tracks.length, 2);
      assert.equal(tracks[1]!.stopped, false);

      mic.stop();
      assert.equal(tracks[1]!.stopped, true);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("coerces setMuted(), survives sync ctx.resume() throw, and cleans up partial track listeners if addEventListener throws (cycle 662)", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let ctxClosed = 0;
    class FakeSyncResumeCtx {
      state = "suspended";
      sampleRate = 24_000;
      destination = {};
      resume() {
        throw new Error("sync resume failed");
      }
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        return { onaudioprocess: null, connect() {}, disconnect() {} };
      }
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
      async close() {
        ctxClosed += 1;
        this.state = "closed";
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = FakeSyncResumeCtx;
    try {
      const t1Removed: string[] = [];
      const t1 = {
        readyState: "live",
        stopped: false,
        stop() {
          this.stopped = true;
        },
        addEventListener() {},
        removeEventListener(ev: string) {
          t1Removed.push(ev);
        },
      };
      const t2 = {
        readyState: "live",
        stopped: false,
        stop() {
          this.stopped = true;
        },
        addEventListener() {
          throw new Error("addEventListener boom");
        },
        removeEventListener() {},
      };

      const errors: unknown[] = [];
      const micFail = new LiveMicStream(
        { onError: (e) => errors.push(e) },
        {
          getUserMediaImpl: async () =>
            ({ getTracks: () => [t1, t2] }) as unknown as MediaStream,
        },
      );
      micFail.setMuted(1 as unknown as boolean);
      assert.equal(micFail.isMuted, true);
      micFail.setMuted(0 as unknown as boolean);
      assert.equal(micFail.isMuted, false);

      await assert.rejects(() => micFail.start(), /addEventListener boom/);
      assert.equal(micFail.isRunning, false);
      assert.deepEqual(t1Removed, ["ended"]);
      assert.equal(t1.stopped, true);
      assert.equal(t2.stopped, true);
      assert.equal(ctxClosed, 1);
      assert.equal(errors.length, 1);

      // Also verify sync ctx.resume() throw alone does not abort a valid single-track start
      const tOk = makeFakeTrack();
      const micOk = new LiveMicStream(
        {},
        { getUserMediaImpl: async () => makeFakeStream(tOk) },
      );
      await micOk.start();
      assert.equal(micOk.isRunning, true);
      micOk.stop();
      assert.equal(tOk.stopped, true);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("hardens hostile navigator.mediaDevices, non-Promise AudioContext.close(), null options/handlers, bad audio buffers, and bufferToBase64 views (cycle 674)", async () => {
    // bufferToBase64 handles null/invalid inputs and ArrayBufferView slices cleanly
    assert.equal(bufferToBase64(null as unknown as ArrayBuffer), "");
    assert.equal(bufferToBase64(new ArrayBuffer(0)), "");
    const view = new Uint8Array([0, 65, 66, 67, 0]).subarray(1, 4);
    assert.equal(bufferToBase64(view as unknown as ArrayBuffer), btoa("ABC"));

    // Constructor tolerates null handlers/options and non-function getUserMediaImpl
    const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      get() {
        return {
          get mediaDevices() {
            throw new Error("SecurityError: mediaDevices blocked");
          },
        };
      },
    });
    try {
      const micHostile = new LiveMicStream(
        null as unknown as Record<string, never>,
        { getUserMediaImpl: "not-a-fn" as unknown as typeof navigator.mediaDevices.getUserMedia },
      );
      await assert.rejects(() => micHostile.start(), /No microphone API/);
    } finally {
      if (origNavDesc) {
        Object.defineProperty(globalThis, "navigator", origNavDesc);
      } else {
        delete (globalThis as Record<string, unknown>).navigator;
      }
    }

    // Survives non-Promise AudioContext.close(), hostile sampleRate getter, and throwing getChannelData(0)
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let capturedProc: { onaudioprocess: ((ev: unknown) => void) | null } | null = null;
    let closeCalls = 0;
    class SyncCloseCtx {
      state = "running";
      destination = {};
      get sampleRate() {
        throw new Error("hostile sampleRate");
      }
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        capturedProc = { onaudioprocess: null };
        return Object.assign(capturedProc, { connect() {}, disconnect() {} });
      }
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
      close() {
        closeCalls += 1;
        return undefined; // non-Promise mock
      }
    }
    (globalThis as { AudioContext?: unknown }).AudioContext = SyncCloseCtx;
    try {
      const pcmChunks: ArrayBuffer[] = [];
      const mic = new LiveMicStream(
        { onPcm16: (pcm) => pcmChunks.push(pcm) },
        { getUserMediaImpl: async () => makeFakeStream(makeFakeTrack()) },
      );
      await mic.start();
      assert.ok(capturedProc?.onaudioprocess);
      // Hostile/empty audio buffer event should not throw
      capturedProc!.onaudioprocess!({
        inputBuffer: {
          getChannelData() {
            throw new Error("bad buffer");
          },
        },
      });
      // Valid audio buffer with hostile ctx.sampleRate falls back cleanly to targetSampleRate
      capturedProc!.onaudioprocess!({
        inputBuffer: {
          getChannelData() {
            return new Float32Array([0.25, -0.25, 0.5, -0.5]);
          },
        },
      });
      assert.equal(pcmChunks.length, 1);
      assert.equal(pcmChunks[0]!.byteLength, 8);
      mic.stop();
      assert.equal(closeCalls, 1);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("survives throwing onaudioprocess setter during stop, closed AudioContext after resume, extreme sampleRate ratio, and detached ArrayBuffer (cycle 691)", async () => {
    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let closeCalls = 0;
    let sourceDisconnected = 0;
    let silentDisconnected = 0;
    let processorDisconnected = 0;
    let capturedHandler: ((ev: unknown) => void) | null = null;

    class ThrowingProcessorSetterCtx {
      state: AudioContextState = "running";
      sampleRate = 1e-308; // extreme tiny rate would overflow ratio=0 without guard
      destination = {};
      createMediaStreamSource() {
        return {
          connect() {},
          disconnect() {
            sourceDisconnected += 1;
          },
        };
      }
      createScriptProcessor() {
        return {
          get onaudioprocess() {
            return capturedHandler;
          },
          set onaudioprocess(fn: ((ev: unknown) => void) | null) {
            if (fn === null) {
              throw new Error("teardown setter boom");
            }
            capturedHandler = fn;
          },
          connect() {},
          disconnect() {
            processorDisconnected += 1;
          },
        };
      }
      createGain() {
        return {
          gain: { value: 1 },
          connect() {},
          disconnect() {
            silentDisconnected += 1;
          },
        };
      }
      async close() {
        this.state = "closed";
        closeCalls += 1;
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = ThrowingProcessorSetterCtx;
    try {
      const track = makeFakeTrack();
      const pcmChunks: ArrayBuffer[] = [];
      const mic = new LiveMicStream(
        { onPcm16: (pcm) => pcmChunks.push(pcm) },
        {
          sampleRate: 24_000,
          // Return an iterable Set from getTracks() to verify non-Array iterable support
          getUserMediaImpl: async () =>
            ({
              getTracks: () => new Set([track]),
            }) as unknown as MediaStream,
        },
      );

      await mic.start();
      assert.equal(mic.isRunning, true);
      assert.ok(capturedHandler);

      // Tiny fromRate must not explode into 262,144-sample allocation; falls back to input length (4 samples = 8 bytes)
      capturedHandler!({
        inputBuffer: { getChannelData: () => new Float32Array([0.1, -0.1, 0.2, -0.2]) },
      });
      assert.equal(pcmChunks.length, 1);
      assert.equal(pcmChunks[0]!.byteLength, 8);

      // stop() must not abort when processor.onaudioprocess = null throws; all resources still released
      mic.stop();
      assert.equal(mic.isRunning, false);
      assert.equal(processorDisconnected, 1);
      assert.equal(sourceDisconnected, 1);
      assert.equal(silentDisconnected, 1);
      assert.equal(track.stopped, true);
      assert.equal(closeCalls, 1);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }

    // AudioContext transitioning to "closed" during await resume() must abort cleanly & stop tracks
    let closedCtxTrackStopped = false;
    class ClosesDuringResumeCtx {
      state: AudioContextState = "suspended";
      sampleRate = 24_000;
      destination = {};
      async resume() {
        this.state = "closed";
      }
      createMediaStreamSource() {
        throw new Error("should not createMediaStreamSource on closed ctx");
      }
      createScriptProcessor() {
        throw new Error("should not createScriptProcessor on closed ctx");
      }
      createGain() {
        throw new Error("should not createGain on closed ctx");
      }
      async close() {}
    }
    (globalThis as { AudioContext?: unknown }).AudioContext = ClosesDuringResumeCtx;
    try {
      const t = makeFakeTrack();
      const origStop = t.stop.bind(t);
      t.stop = () => {
        closedCtxTrackStopped = true;
        origStop();
      };
      const errors: unknown[] = [];
      const mic = new LiveMicStream(
        { onError: (e) => errors.push(e) },
        { getUserMediaImpl: async () => makeFakeStream(t) },
      );
      await assert.rejects(() => mic.start(), /AudioContext closed/i);
      assert.equal(mic.isRunning, false);
      assert.equal(closedCtxTrackStopped, true);
      assert.equal(errors.length, 1);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }

    // Detached ArrayBuffer view passed to bufferToBase64 must return "" without throwing
    const ab = new ArrayBuffer(4);
    const view = new Uint8Array(ab);
    if (typeof (ab as ArrayBuffer & { transfer?: () => ArrayBuffer }).transfer === "function") {
      (ab as ArrayBuffer & { transfer: () => ArrayBuffer }).transfer();
      assert.equal(bufferToBase64(view as unknown as ArrayBuffer), "");
    }
  });

  it("single-reads flipping ctor options, bounds track iteration to MAX_MEDIA_TRACKS, and isolates throwing track cleanups (cycle 707)", async () => {
    let rateReads = 0;
    let gumReads = 0;
    let stoppedCount = 0;
    const hugeStream = {
      getTracks() {
        return {
          *[Symbol.iterator]() {
            for (let i = 0; i < 200; i++) {
              yield {
                readyState: "live",
                stop() {
                  stoppedCount++;
                },
                addEventListener() {},
                removeEventListener() {
                  throw new Error("remove boom");
                },
              };
            }
          },
        };
      },
    } as unknown as MediaStream;

    const hostileOpts = {
      get sampleRate() {
        rateReads++;
        return rateReads === 1 ? 16_000 : 999_999;
      },
      get getUserMediaImpl() {
        gumReads++;
        return gumReads === 1 ? async () => hugeStream : undefined;
      },
    };

    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    class OkCtx {
      state = "running";
      sampleRate = 16_000;
      destination = {};
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        return { onaudioprocess: null, connect() {}, disconnect() {} };
      }
      createGain() {
        return { gain: { value: 0 }, connect() {}, disconnect() {} };
      }
      close() {
        this.state = "closed";
        return Promise.resolve();
      }
    }
    (globalThis as { AudioContext?: unknown }).AudioContext = OkCtx;
    try {
      const mic = new LiveMicStream({}, hostileOpts as unknown as MicStreamOptions);
      assert.equal(rateReads, 1);
      assert.equal(gumReads, 1);
      assert.equal(mic.targetSampleRate, 16_000);
      await mic.start();
      assert.equal(mic.isRunning, true);
      assert.doesNotThrow(() => mic.stop());
      assert.equal(mic.isRunning, false);
      assert.equal(stoppedCount, 64);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("bounds oversized same-rate mic frames, rejects oversized bufferToBase64, and suppresses stale onTrackEnded error after re-entrant start (cycle 747)", async () => {
    // Oversized bufferToBase64 returns empty string instead of allocating huge base64
    assert.equal(bufferToBase64(new ArrayBuffer(MAX_MIC_PCM_BYTES + 2)), "");

    const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    let capturedOnAudioProcess: null | ((ev: { inputBuffer: { getChannelData: (c: number) => Float32Array } }) => void) = null;
    const pcmChunks: ArrayBuffer[] = [];
    const errors: unknown[] = [];
    const endedListeners: Array<() => void> = [];
    let restartTriggered = false;

    class SameRateCtx {
      state = "running";
      sampleRate = 24_000;
      destination = {};
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        return {
          set onaudioprocess(fn: typeof capturedOnAudioProcess) {
            capturedOnAudioProcess = fn;
          },
          get onaudioprocess() {
            return capturedOnAudioProcess;
          },
          connect() {},
          disconnect() {},
        };
      }
      createGain() {
        return { gain: { value: 0 }, connect() {}, disconnect() {} };
      }
      close() {
        this.state = "closed";
        return Promise.resolve();
      }
    }

    (globalThis as { AudioContext?: unknown }).AudioContext = SameRateCtx;
    try {
      const makeStream = () => ({
        getTracks: () => [
          {
            readyState: "live",
            stop() {
              this.readyState = "ended";
            },
            addEventListener(type: string, fn: () => void) {
              if (type === "ended") endedListeners.push(fn);
            },
            removeEventListener() {},
          },
        ],
      }) as unknown as MediaStream;

      const mic = new LiveMicStream(
        {
          onPcm16: (buf) => pcmChunks.push(buf),
          onError: (err) => errors.push(err),
          onLevel: (lvl) => {
            if (lvl === 0 && !restartTriggered) {
              restartTriggered = true;
              void mic.start();
            }
          },
        },
        { sampleRate: 24_000, getUserMediaImpl: async () => makeStream() },
      );

      await mic.start();
      assert.ok(capturedOnAudioProcess);
      // Same-rate frame larger than MAX_MIC_FRAME_SAMPLES is bounded to MAX_MIC_FRAME_SAMPLES * 2 bytes
      const huge = new Float32Array(MAX_MIC_FRAME_SAMPLES + 1024);
      huge[0] = 0.5;
      capturedOnAudioProcess!({ inputBuffer: { getChannelData: () => huge } });
      assert.equal(pcmChunks.length, 1);
      assert.equal(pcmChunks[0]!.byteLength, MAX_MIC_FRAME_SAMPLES * 2);

      // External track ended triggers stop() -> onLevel(0) -> re-entrant start(); stale onError must be suppressed
      assert.ok(endedListeners.length >= 1);
      endedListeners[0]!();
      await Promise.resolve();
      assert.equal(errors.length, 0);
      mic.stop();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = origCtx;
    }
  });

  it("rejects array handlers/options/media, survives hostile/non-function AudioContext, and guards btoa (cycle 762)", async () => {
    const arrayHandlers = [] as unknown as MicStreamHandlers & { onLevel?: (n: number) => void };
    let arrayLevelCalled = false;
    arrayHandlers.onLevel = () => {
      arrayLevelCalled = true;
    };
    const arrayOptions = [] as unknown as { sampleRate?: number };
    arrayOptions.sampleRate = 16_000;
    const micFromArrays = new LiveMicStream(arrayHandlers, arrayOptions);
    assert.equal(micFromArrays.targetSampleRate, 24_000);
    micFromArrays.stop();
    assert.equal(arrayLevelCalled, false);

    // Array returned by getUserMedia is rejected cleanly as NotReadableError
    const micArrayMedia = new LiveMicStream(
      {},
      { getUserMediaImpl: async () => ([] as unknown as MediaStream) },
    );
    await assert.rejects(
      () => micArrayMedia.start(),
      (err: unknown) => (err as { name?: string })?.name === "NotReadableError",
    );

    // Hostile AudioContext getter falls back to webkitAudioContext; non-function AudioContext throws cleanly
    const origCtxDesc = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
    const origWebkitDesc = Object.getOwnPropertyDescriptor(globalThis, "webkitAudioContext");
    const origBtoaDesc = Object.getOwnPropertyDescriptor(globalThis, "btoa");
    try {
      Object.defineProperty(globalThis, "AudioContext", {
        configurable: true,
        get() {
          throw new Error("hostile AudioContext getter");
        },
      });
      Object.defineProperty(globalThis, "webkitAudioContext", {
        configurable: true,
        writable: true,
        value: { notAConstructor: true },
      });
      const fakeStream = { getTracks: () => [] } as unknown as MediaStream;
      const micBadCtx = new LiveMicStream(
        {},
        { getUserMediaImpl: async () => fakeStream },
      );
      await assert.rejects(() => micBadCtx.start(), /no AudioContext/i);

      // Missing/throwing btoa returns "" cleanly instead of throwing
      Object.defineProperty(globalThis, "btoa", {
        configurable: true,
        writable: true,
        value: () => {
          throw new Error("btoa exploded");
        },
      });
      const pcm = new Uint8Array([1, 2, 3, 4]).buffer;
      assert.equal(bufferToBase64(pcm), "");

      Object.defineProperty(globalThis, "btoa", {
        configurable: true,
        writable: true,
        value: undefined,
      });
      assert.equal(bufferToBase64(pcm), "");
    } finally {
      if (origCtxDesc) Object.defineProperty(globalThis, "AudioContext", origCtxDesc);
      else delete (globalThis as Record<string, unknown>).AudioContext;
      if (origWebkitDesc) Object.defineProperty(globalThis, "webkitAudioContext", origWebkitDesc);
      else delete (globalThis as Record<string, unknown>).webkitAudioContext;
      if (origBtoaDesc) Object.defineProperty(globalThis, "btoa", origBtoaDesc);
      else delete (globalThis as Record<string, unknown>).btoa;
    }
  });
});
