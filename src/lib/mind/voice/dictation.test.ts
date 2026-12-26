import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  appendDictationText,
  blobToBase64,
  createDictationRecorder,
  MAX_DICTATION_AUDIO_BYTES,
  MAX_DICTATION_CHUNKS,
  preferredDictationMime,
  MAX_DICTATION_TEXT_CHARS, MAX_DICTATION_MIME_CHARS } from "./dictation.ts";

function makeFakeStream() {
  let stoppedCount = 0;
  const track = {
    stop() {
      stoppedCount += 1;
    },
  };
  const stream = {
    getTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, getStoppedCount: () => stoppedCount };
}

class FakeMediaRecorder {
  static isTypeSupported = (_mime: string) => true;
  static throwOnConstruct = false;
  static instances: FakeMediaRecorder[] = [];

  state: "inactive" | "recording" | "paused" = "inactive";
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: { error?: Error }) => void) | null = null;
  autoFireStop = true;
  stopCalls = 0;

  constructor(_stream: MediaStream, options?: { mimeType?: string }) {
    if (FakeMediaRecorder.throwOnConstruct) {
      throw new Error("MediaRecorder unsupported");
    }
    this.mimeType = options?.mimeType || "audio/webm";
    FakeMediaRecorder.instances.push(this);
  }

  start(_timeslice?: number) {
    this.state = "recording";
  }

  stop() {
    this.stopCalls += 1;
    this.state = "inactive";
    if (this.autoFireStop) {
      this.onstop?.();
    }
  }
}

describe("dictation helpers", () => {
  it("appends transcript into the composer without wiping existing draft", () => {
    assert.equal(appendDictationText("", "hello"), "hello");
    assert.equal(appendDictationText("Hi", "there"), "Hi there");
    assert.equal(appendDictationText("Hi ", "there"), "Hi there");
    assert.equal(appendDictationText("  ", "x"), "x");
  });

  it("stops mic tracks if MediaRecorder construction fails", async () => {
    const prevMR = globalThis.MediaRecorder;
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.throwOnConstruct = true;
    (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder;
    try {
      const { stream, getStoppedCount } = makeFakeStream();
      await assert.rejects(
        () => createDictationRecorder({ getUserMedia: async () => stream }),
        /MediaRecorder unsupported/,
      );
      assert.equal(getStoppedCount(), 1);
    } finally {
      FakeMediaRecorder.throwOnConstruct = false;
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = prevMR;
    }
  });

  it("cleans up partial AudioContext if analyser setup throws", async () => {
    const prevMR = globalThis.MediaRecorder;
    const prevAC = globalThis.AudioContext;
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.throwOnConstruct = false;
    (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder;

    let closeCalls = 0;
    class BrokenAudioContext {
      resume() {
        return Promise.reject(new Error("autoplay blocked"));
      }
      createMediaStreamSource() {
        throw new Error("source failed");
      }
      close() {
        closeCalls += 1;
        return Promise.resolve();
      }
    }
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = BrokenAudioContext;

    try {
      const { stream, getStoppedCount } = makeFakeStream();
      const rec = await createDictationRecorder({ getUserMedia: async () => stream });
      assert.equal(closeCalls, 1);
      assert.equal(rec.getLevel(), 0);
      await rec.stop();
      assert.equal(getStoppedCount(), 1);
    } finally {
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = prevMR;
      (globalThis as unknown as { AudioContext: unknown }).AudioContext = prevAC;
    }
  });

  it("deduplicates concurrent stop() calls and settles pending stop() on cancel() or onerror", async () => {
    const prevMR = globalThis.MediaRecorder;
    const prevAC = globalThis.AudioContext;
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.throwOnConstruct = false;
    (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder;
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = undefined;

    try {
      // Concurrent stop() shares one promise and settles on cancel()
      const s1 = makeFakeStream();
      const rec1 = await createDictationRecorder({ getUserMedia: async () => s1.stream });
      const mr1 = FakeMediaRecorder.instances.at(-1)!;
      mr1.autoFireStop = false;
      await rec1.start();
      mr1.ondataavailable?.({ data: new Blob(["abc"], { type: "audio/webm" }) });
      const p1 = rec1.stop();
      const p2 = rec1.stop();
      assert.equal(p1, p2);
      assert.equal(mr1.stopCalls, 1);
      rec1.cancel();
      const cancelledRes = await p1;
      assert.equal(cancelledRes.blob.size, 0);
      assert.equal(s1.getStoppedCount(), 1);
      await assert.rejects(() => rec1.start(), /stopped or cancelled/);

      // Pending stop() rejects cleanly if recorder emits onerror instead of onstop
      const s2 = makeFakeStream();
      const rec2 = await createDictationRecorder({ getUserMedia: async () => s2.stream });
      const mr2 = FakeMediaRecorder.instances.at(-1)!;
      mr2.autoFireStop = false;
      await rec2.start();
      const stopErrPromise = rec2.stop();
      mr2.onerror?.({ error: new Error("encoder crashed") });
      await assert.rejects(() => stopErrPromise, /encoder crashed/);
      assert.equal(s2.getStoppedCount(), 1);
    } finally {
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = prevMR;
      (globalThis as unknown as { AudioContext: unknown }).AudioContext = prevAC;
    }
  });

  it("preferredDictationMime falls back safely when MediaRecorder.isTypeSupported throws", () => {
    const prevMR = globalThis.MediaRecorder;
    (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = {
      isTypeSupported() {
        throw new Error("boom");
      },
    };
    try {
      assert.equal(preferredDictationMime(), "audio/webm");
    } finally {
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = prevMR;
    }
  });

  it("hardens non-string inputs, malformed streams, nullish data events, and handler detachment", async () => {
    assert.equal(appendDictationText(null as unknown as string, "hi"), "hi");
    assert.equal(appendDictationText("hi", null as unknown as string), "hi");
    assert.equal(await blobToBase64(null as unknown as Blob), "");
    assert.equal(await blobToBase64(new Blob([])), "");
    assert.equal(await blobToBase64(new Blob(["ok"])), btoa("ok"));

    await assert.rejects(
      () => createDictationRecorder({ getUserMedia: async () => null as unknown as MediaStream }),
      /stream is unavailable/i,
    );

    const prevMR = globalThis.MediaRecorder;
    const prevAC = globalThis.AudioContext;
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.throwOnConstruct = false;
    (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder;
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = undefined;

    try {
      const { stream } = makeFakeStream();
      const rec = await createDictationRecorder({
        getUserMedia: async () => stream,
        mimeType: "   ",
      });
      const mr = FakeMediaRecorder.instances.at(-1)!;
      await rec.start();
      // Malformed / nullish ondataavailable events do not throw
      assert.doesNotThrow(() => mr.ondataavailable?.(null as unknown as { data: Blob }));
      assert.doesNotThrow(() => mr.ondataavailable?.({ data: null as unknown as Blob }));
      mr.ondataavailable?.({ data: new Blob(["hi"], { type: "audio/webm" }) });

      const first = await rec.stop();
      assert.equal(first.blob.size, 2);
      assert.equal(mr.ondataavailable, null);
      assert.equal(mr.onstop, null);
      assert.equal(mr.onerror, null);

      // Subsequent stop() after synchronous onstop settles cleanly with empty blob
      const second = await rec.stop();
      assert.equal(second.blob.size, 0);

      // If recorder.start() throws, stream tracks and handlers are cleaned up immediately
      const sFail = makeFakeStream();
      const recFail = await createDictationRecorder({ getUserMedia: async () => sFail.stream });
      const mrFail = FakeMediaRecorder.instances.at(-1)!;
      mrFail.start = () => {
        throw new Error("start failed");
      };
      await assert.rejects(() => recFail.start(), /start failed/);
      assert.equal(sFail.getStoppedCount(), 1);
      assert.equal(mrFail.ondataavailable, null);
      assert.equal(mrFail.onstop, null);
      assert.equal(mrFail.onerror, null);
    } finally {
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = prevMR;
      (globalThis as unknown as { AudioContext: unknown }).AudioContext = prevAC;
    }
  });

  it("defers track cleanup until async onstop, propagates mid-recording onerror, and times out hung stop()", async () => {
    const prevMR = globalThis.MediaRecorder;
    const prevAC = globalThis.AudioContext;
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.throwOnConstruct = false;
    (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder;
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = undefined;

    try {
      // 1) Async stop keeps tracks alive until onstop so final dataavailable chunk is flushed
      const sAsync = makeFakeStream();
      const recAsync = await createDictationRecorder({ getUserMedia: async () => sAsync.stream });
      const mrAsync = FakeMediaRecorder.instances.at(-1)!;
      mrAsync.autoFireStop = false;
      await recAsync.start();
      mrAsync.ondataavailable?.({ data: new Blob(["part1-"], { type: "audio/webm" }) });
      const stopP = recAsync.stop();
      assert.equal(sAsync.getStoppedCount(), 0, "tracks must stay live until onstop fires");
      mrAsync.ondataavailable?.({ data: new Blob(["part2"], { type: "audio/webm" }) });
      mrAsync.onstop?.();
      const resAsync = await stopP;
      assert.equal(await resAsync.blob.text(), "part1-part2");
      assert.equal(sAsync.getStoppedCount(), 1);

      // 2) Mid-recording onerror before stop() rejects subsequent stop() instead of returning empty blob
      const sErr = makeFakeStream();
      const recErr = await createDictationRecorder({ getUserMedia: async () => sErr.stream });
      const mrErr = FakeMediaRecorder.instances.at(-1)!;
      await recErr.start();
      mrErr.state = "inactive";
      mrErr.onerror?.({ error: new Error("mic disconnected") });
      assert.equal(sErr.getStoppedCount(), 1);
      await assert.rejects(() => recErr.stop(), /mic disconnected/);

      // 3) Hung async recorder.stop() settles via stopTimeoutMs and cleans up tracks
      const sHang = makeFakeStream();
      const recHang = await createDictationRecorder({
        getUserMedia: async () => sHang.stream,
        stopTimeoutMs: 25,
      });
      const mrHang = FakeMediaRecorder.instances.at(-1)!;
      mrHang.autoFireStop = false;
      await recHang.start();
      mrHang.ondataavailable?.({ data: new Blob(["tail"], { type: "audio/webm" }) });
      const hangRes = await recHang.stop();
      assert.equal(await hangRes.blob.text(), "tail");
      assert.equal(sHang.getStoppedCount(), 1);
      assert.equal(mrHang.onstop, null);
    } finally {
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = prevMR;
      (globalThis as unknown as { AudioContext: unknown }).AudioContext = prevAC;
    }
  });

  it("preserves audio on unexpected early onstop, settles post-cancel stop() immediately, and cleans up before resolving cancel", async () => {
    const prevMR = globalThis.MediaRecorder;
    const prevAC = globalThis.AudioContext;
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.throwOnConstruct = false;
    (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder;
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = undefined;

    try {
      // 1) Unexpected early onstop (e.g. mic unplugged) preserves recorded chunks for later stop()
      const sEarly = makeFakeStream();
      const recEarly = await createDictationRecorder({ getUserMedia: async () => sEarly.stream });
      const mrEarly = FakeMediaRecorder.instances.at(-1)!;
      await recEarly.start();
      mrEarly.ondataavailable?.({ data: new Blob(["saved-before-unplug"], { type: "audio/webm" }) });
      mrEarly.state = "inactive";
      mrEarly.onstop?.();
      assert.equal(sEarly.getStoppedCount(), 1);
      const earlyRes = await recEarly.stop();
      assert.equal(await earlyRes.blob.text(), "saved-before-unplug");
      // Second stop() after draining finishedResult returns empty blob cleanly
      const secondRes = await recEarly.stop();
      assert.equal(secondRes.blob.size, 0);

      // 2) Post-cancel stop() resolves immediately even if MediaRecorder stays non-inactive
      const sCancel = makeFakeStream();
      const recCancel = await createDictationRecorder({
        getUserMedia: async () => sCancel.stream,
        stopTimeoutMs: 5_000,
      });
      const mrCancel = FakeMediaRecorder.instances.at(-1)!;
      mrCancel.autoFireStop = false;
      let stopCalls = 0;
      mrCancel.stop = () => {
        stopCalls += 1;
        // Simulate a stuck/async MediaRecorder that stays "recording"
      };
      await recCancel.start();
      mrCancel.ondataavailable?.({ data: new Blob(["discard-me"], { type: "audio/webm" }) });
      recCancel.cancel();
      assert.equal(sCancel.getStoppedCount(), 1);
      assert.equal(stopCalls, 1);
      const t0 = Date.now();
      const afterCancel = await recCancel.stop();
      assert.ok(Date.now() - t0 < 500, "post-cancel stop() must not wait for stopTimeoutMs");
      assert.equal(afterCancel.blob.size, 0);
      assert.equal(stopCalls, 1, "post-cancel stop() must not re-invoke recorder.stop()");

      // 3) cancel() while stop() is pending stops tracks BEFORE resolving the pending stop() promise
      const sOrder = makeFakeStream();
      const recOrder = await createDictationRecorder({
        getUserMedia: async () => sOrder.stream,
        stopTimeoutMs: 5_000,
      });
      const mrOrder = FakeMediaRecorder.instances.at(-1)!;
      mrOrder.autoFireStop = false;
      await recOrder.start();
      const pendingStop = recOrder.stop();
      let tracksStoppedWhenResolved = -1;
      const observed = pendingStop.then((res) => {
        tracksStoppedWhenResolved = sOrder.getStoppedCount();
        return res;
      });
      recOrder.cancel();
      const orderRes = await observed;
      assert.equal(orderRes.blob.size, 0);
      assert.equal(tracksStoppedWhenResolved, 1);
    } finally {
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = prevMR;
      (globalThis as unknown as { AudioContext: unknown }).AudioContext = prevAC;
    }
  });

  it("isolates sync audioCtx.resume throws, guards start() during in-flight stop(), detaches handlers individually, and tolerates hostile blob getters (Cycle 664)", async () => {
    const prevMR = (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder;
    const prevAC = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    class SyncResumeThrowAC {
      closed = false;
      resume() {
        throw new Error("sync resume boom");
      }
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createAnalyser() {
        return {
          fftSize: 512,
          getByteTimeDomainData(buf: Uint8Array) {
            buf.fill(200);
          },
        };
      }
      close() {
        this.closed = true;
        return Promise.resolve();
      }
    }
    let lastInstance: HostileDetachMR | null = null;
    class HostileDetachMR {
      static isTypeSupported() {
        return true;
      }
      state: RecordingState = "inactive";
      mimeType = "audio/webm";
      _ondata: ((ev: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      constructor() {
        lastInstance = this;
      }
      get ondataavailable() {
        return this._ondata;
      }
      set ondataavailable(fn: ((ev: { data: Blob }) => void) | null) {
        if (fn === null) throw new Error("read-only ondataavailable");
        this._ondata = fn;
      }
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
      }
    }
    (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = HostileDetachMR;
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = SyncResumeThrowAC;
    try {
      const s = makeFakeStream();
      const rec = await createDictationRecorder({
        getUserMedia: async () => s.stream,
        stopTimeoutMs: 5_000,
      });
      // Level meter stays alive despite synchronous audioCtx.resume() throw
      assert.ok(rec.getLevel() > 0, "analyser should remain active after sync resume throw");
      await rec.start();
      // Hostile BlobEvent getter must not throw out of ondataavailable
      assert.doesNotThrow(() => {
        lastInstance!._ondata?.({
          get data(): Blob {
            throw new Error("hostile blob getter");
          },
        });
      });
      lastInstance!._ondata?.({ data: new Blob(["ok"], { type: "audio/webm" }) });
      const pendingStop = rec.stop();
      // Calling start() while stop() is in flight rejects without wiping chunks
      await assert.rejects(() => rec.start(), /currently stopping/);
      lastInstance!.onstop?.();
      const res = await pendingStop;
      assert.equal(res.blob.size, 2);
      // Even though ondataavailable = null threw, onstop & onerror were still detached
      assert.equal(lastInstance!.onstop, null);
      assert.equal(lastInstance!.onerror, null);

      // blobToBase64 falls back to arrayBuffer() when blob.size throws
      const hostileBlob = {
        get size(): number {
          throw new Error("size getter boom");
        },
        async arrayBuffer() {
          return new Uint8Array([65, 66]).buffer;
        },
      } as unknown as Blob;
      assert.equal(await blobToBase64(hostileBlob), "QUI=");
    } finally {
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = prevMR;
      (globalThis as unknown as { AudioContext: unknown }).AudioContext = prevAC;
    }
  });

  it("cleans up on hostile MediaRecorder handler setters, tolerates hostile options/onerror getters, and guards blobToBase64 (Cycle 696)", async () => {
    const origMR = globalThis.MediaRecorder;
    let stopped = 0;
    try {
      class ThrowingSetterRecorder {
        state = "inactive";
        mimeType = "audio/webm";
        set ondataavailable(_fn: unknown) {
          throw new Error("hostile setter");
        }
        start() {}
        stop() {}
      }
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = ThrowingSetterRecorder;
      const hostileOpts = {
        get mimeType(): string {
          throw new Error("hostile mimeType getter");
        },
        get stopTimeoutMs(): number {
          throw new Error("hostile stopTimeoutMs getter");
        },
        getUserMedia: async () =>
          ({
            getTracks: () => [
              null as unknown as MediaStreamTrack,
              {
                stop: () => {
                  stopped += 1;
                },
              },
            ],
          }) as unknown as MediaStream,
      };
      await assert.rejects(() => createDictationRecorder(hostileOpts), /hostile setter/);
      assert.equal(stopped, 1);

      // Hostile onerror event getter still rejects pending stop()
      let lastRec: { onerror?: ((ev: unknown) => void) | null } | null = null;
      class HostileErrRecorder {
        state = "inactive";
        mimeType = "audio/webm";
        ondataavailable: ((ev: unknown) => void) | null = null;
        onstop: (() => void) | null = null;
        onerror: ((ev: unknown) => void) | null = null;
        constructor() {
          lastRec = this;
        }
        start() {
          this.state = "recording";
        }
        stop() {
          queueMicrotask(() => {
            const hostileEvent = {};
            Object.defineProperty(hostileEvent, "error", {
              get() {
                throw new Error("hostile error getter");
              },
            });
            this.onerror?.(hostileEvent);
          });
        }
      }
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = HostileErrRecorder;
      const rec = await createDictationRecorder({
        stopTimeoutMs: 1e12, // clamped safely
        getUserMedia: async () => ({ getTracks: () => ({ nonIterable: true }) }) as unknown as MediaStream,
      });
      assert.ok(lastRec);
      await rec.start();
      await assert.rejects(() => rec.stop(), /Dictation recording failed/);

      // blobToBase64 guards non-ArrayBuffer return
      const weirdBlob = {
        size: 4,
        arrayBuffer: async () => "not-a-buffer" as unknown as ArrayBuffer,
      } as unknown as Blob;
      assert.equal(await blobToBase64(weirdBlob), "");
    } finally {
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = origMR;
    }
  });


  it("enforces blobToBase64 size bounds, caps recorder chunks/bytes, and cleans up mic tracks if Blob construction throws (Cycle 750)", async () => {
    // 1. blobToBase64 fails fast on blob.size > limit without calling arrayBuffer()
    let arrayBufferCalled = false;
    const hugeSizeBlob = {
      size: MAX_DICTATION_AUDIO_BYTES + 1,
      async arrayBuffer() {
        arrayBufferCalled = true;
        return new Uint8Array(1).buffer;
      },
    } as unknown as Blob;
    await assert.rejects(() => blobToBase64(hugeSizeBlob), /Dictation audio is too large/);
    assert.equal(arrayBufferCalled, false);

    // 2. blobToBase64 rejects oversized buffer even when blob.size lies or throws
    const lyingBlob = {
      size: 4,
      async arrayBuffer() {
        return new Uint8Array(32).buffer;
      },
    } as unknown as Blob;
    await assert.rejects(() => blobToBase64(lyingBlob, 16), /Dictation audio is too large/);

    // 3. Recorder ignores non-finite chunk sizes and caps total bytes & chunk count
    const origMR = globalThis.MediaRecorder;
    const origBlob = globalThis.Blob;
    try {
      let lastRec: {
        state: string;
        mimeType: string;
        ondataavailable: ((ev: unknown) => void) | null;
        onstop: (() => void) | null;
        onerror: ((ev: unknown) => void) | null;
      } | null = null;
      class CapRecorder {
        state = "inactive";
        mimeType = "audio/webm";
        ondataavailable: ((ev: unknown) => void) | null = null;
        onstop: (() => void) | null = null;
        onerror: ((ev: unknown) => void) | null = null;
        constructor() {
          lastRec = this;
        }
        start() {
          this.state = "recording";
        }
        stop() {
          this.state = "inactive";
          queueMicrotask(() => this.onstop?.());
        }
      }
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = CapRecorder;

      const rec = await createDictationRecorder({
        getUserMedia: async () => ({ getTracks: () => [] }) as unknown as MediaStream,
      });
      await rec.start();
      // Non-finite chunk size is ignored
      lastRec!.ondataavailable?.({ data: { size: Number.POSITIVE_INFINITY } });
      lastRec!.ondataavailable?.({ data: { size: Number.NaN } });
      // Valid small chunk accepted
      lastRec!.ondataavailable?.({ data: new origBlob(["abcd"], { type: "audio/webm" }) });
      // Oversized chunk triggers byte cap and is dropped, along with subsequent chunks
      lastRec!.ondataavailable?.({ data: { size: MAX_DICTATION_AUDIO_BYTES } });
      lastRec!.ondataavailable?.({ data: new origBlob(["efgh"], { type: "audio/webm" }) });
      const cappedRes = await rec.stop();
      assert.equal(cappedRes.blob.size, 4);

      // Chunk count cap stops accepting chunks past MAX_DICTATION_CHUNKS
      const rec2 = await createDictationRecorder({
        getUserMedia: async () => ({ getTracks: () => [] }) as unknown as MediaStream,
      });
      await rec2.start();
      const oneByte = new origBlob(["x"], { type: "audio/webm" });
      for (let i = 0; i < MAX_DICTATION_CHUNKS + 10; i++) {
        lastRec!.ondataavailable?.({ data: oneByte });
      }
      const chunkCappedRes = await rec2.stop();
      assert.equal(chunkCappedRes.blob.size, MAX_DICTATION_CHUNKS);

      // 4. If Blob construction throws during onstop, mic tracks are still stopped and stop() rejects cleanly
      let tracksStopped = 0;
      const rec3 = await createDictationRecorder({
        getUserMedia: async () =>
          ({
            getTracks: () => [
              {
                stop: () => {
                  tracksStopped += 1;
                },
              },
            ],
          }) as unknown as MediaStream,
      });
      await rec3.start();
      (globalThis as unknown as { Blob: unknown }).Blob = class ThrowingBlob {
        constructor() {
          throw new Error("blob oom");
        }
      };
      await assert.rejects(() => rec3.stop(), /blob oom/);
      assert.equal(tracksStopped, 1);
    } finally {
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = origMR;
      (globalThis as unknown as { Blob: unknown }).Blob = origBlob;
    }
  });

  it("guards hostile globals, array inputs, and unbounded dictation text/mime (cycle 767)", async () => {
    const origMRDesc = Object.getOwnPropertyDescriptor(globalThis, "MediaRecorder");
    const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const origBtoaDesc = Object.getOwnPropertyDescriptor(globalThis, "btoa");
    try {
      Object.defineProperty(globalThis, "MediaRecorder", {
        configurable: true,
        get() {
          throw new Error("hostile MediaRecorder");
        },
      });
      assert.equal(preferredDictationMime(), "audio/webm");

      // Missing/hostile MediaRecorder stops acquired mic tracks before throwing
      let tracksStopped = 0;
      await assert.rejects(
        () =>
          createDictationRecorder({
            getUserMedia: async () =>
              ({
                getTracks: () => [{ stop: () => { tracksStopped += 1; } }],
              }) as unknown as MediaStream,
          }),
        /MediaRecorder is not available/,
      );
      assert.equal(tracksStopped, 1);

      // Hostile navigator getter fails cleanly via rejected promise
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        get() {
          throw new Error("hostile navigator");
        },
      });
      await assert.rejects(
        () => createDictationRecorder([] as unknown as Parameters<typeof createDictationRecorder>[0]),
        /Microphone access is not available/,
      );

      // Array-as-blob is rejected cleanly
      const fakeArrayBlob = Object.assign([], { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer });
      assert.equal(await blobToBase64(fakeArrayBlob as unknown as Blob), "");

      // Hostile global btoa falls back cleanly to Buffer
      Object.defineProperty(globalThis, "btoa", {
        configurable: true,
        get() {
          throw new Error("hostile btoa");
        },
      });
      const b64 = await blobToBase64(new Blob([new Uint8Array([65, 66, 67])]));
      assert.equal(b64, "QUJD");

      // appendDictationText bounds oversized inputs without splitting surrogate pairs
      const huge = "a".repeat(MAX_DICTATION_TEXT_CHARS - 1) + "\u{1F600}tail";
      const appended = appendDictationText(huge, "ok");
      assert.equal(appended.startsWith("a".repeat(MAX_DICTATION_TEXT_CHARS - 1)), true);
      const beforeSpace = appended.slice(0, appended.lastIndexOf(" "));
      const lastCode = beforeSpace.charCodeAt(beforeSpace.length - 1);
      assert.equal(lastCode >= 0xd800 && lastCode <= 0xdbff, false);
      assert.equal(MAX_DICTATION_MIME_CHARS, 128);
    } finally {
      if (origMRDesc) Object.defineProperty(globalThis, "MediaRecorder", origMRDesc);
      else delete (globalThis as Record<string, unknown>).MediaRecorder;
      if (origNavDesc) Object.defineProperty(globalThis, "navigator", origNavDesc);
      else delete (globalThis as Record<string, unknown>).navigator;
      if (origBtoaDesc) Object.defineProperty(globalThis, "btoa", origBtoaDesc);
      else delete (globalThis as Record<string, unknown>).btoa;
    }
  });
});
