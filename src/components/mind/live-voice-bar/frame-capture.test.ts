import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  captureCameraJpeg,
  openCameraStream,
  openScreenStream,
  readTextFile,
  sampleVideoFrames,
  startMediaFrameStream,
} from "./frame-capture.ts";

type Listener = () => void;

function makeFakeTrack(initialState: "live" | "ended" = "live") {
  let stopped = 0;
  let readyState = initialState;
  const listeners = new Map<string, Set<Listener>>();
  return {
    get readyState() {
      return readyState;
    },
    get stoppedCount() {
      return stopped;
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0;
    },
    addEventListener(event: string, fn: Listener) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    },
    removeEventListener(event: string, fn: Listener) {
      listeners.get(event)?.delete(fn);
    },
    stop() {
      stopped += 1;
      readyState = "ended";
    },
    emitEnded() {
      readyState = "ended";
      for (const fn of [...(listeners.get("ended") ?? [])]) fn();
    },
  };
}

function makeFakeStream(tracks: ReturnType<typeof makeFakeTrack>[]) {
  return {
    getTracks: () => tracks,
    getVideoTracks: () => tracks,
  } as unknown as MediaStream;
}

function makeFakeVideo(opts?: {
  videoWidth?: number;
  videoHeight?: number;
  duration?: number;
  playImpl?: () => Promise<void>;
  onSrcSet?: (video: FakeVideo, url: string) => void;
  onCurrentTimeSet?: (video: FakeVideo, t: number) => void;
}) {
  const listeners = new Map<string, Set<Listener>>();
  let _src = "";
  let _currentTime = 0;
  const video = {
    muted: false,
    playsInline: false,
    preload: "",
    srcObject: null as unknown,
    videoWidth: opts?.videoWidth ?? 640,
    videoHeight: opts?.videoHeight ?? 360,
    duration: opts?.duration ?? 3,
    pausedCount: 0,
    loadCount: 0,
    removedSrcCount: 0,
    onloadeddata: null as (() => void) | null,
    onerror: null as (() => void) | null,
    get src() {
      return _src;
    },
    set src(val: string) {
      _src = val;
      if (val) opts?.onSrcSet?.(video, val);
    },
    get currentTime() {
      return _currentTime;
    },
    set currentTime(val: number) {
      _currentTime = val;
      opts?.onCurrentTimeSet?.(video, val);
    },
    play: opts?.playImpl ?? (async () => undefined),
    pause() {
      video.pausedCount += 1;
    },
    load() {
      video.loadCount += 1;
    },
    removeAttribute(attr: string) {
      if (attr === "src") {
        video.removedSrcCount += 1;
        _src = "";
      }
    },
    addEventListener(event: string, fn: Listener) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    },
    removeEventListener(event: string, fn: Listener) {
      listeners.get(event)?.delete(fn);
    },
    emit(event: string) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn();
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0;
    },
  };
  return video;
}

type FakeVideo = ReturnType<typeof makeFakeVideo>;

function makeFakeCanvas(opts?: { throwOnToDataURL?: boolean; jpegBase64?: string }) {
  return {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage: () => undefined,
    }),
    toDataURL: () => {
      if (opts?.throwOnToDataURL) throw new Error("tainted canvas");
      return `data:image/jpeg;base64,${opts?.jpegBase64 ?? "FAKEJPEG"}`;
    },
  };
}

function withFakeBrowserEnv(
  env: {
    video: FakeVideo;
    canvas?: ReturnType<typeof makeFakeCanvas>;
    mediaDevices?: Partial<MediaDevices>;
    onCreateObjectURL?: (obj: unknown) => string;
    onRevokeObjectURL?: (url: string) => void;
  },
  fn: () => Promise<void>,
): Promise<void> {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevCreate = URL.createObjectURL;
  const prevRevoke = URL.revokeObjectURL;

  (globalThis as Record<string, unknown>).document = {
    createElement(tag: string) {
      if (tag === "video") return env.video;
      if (tag === "canvas") return env.canvas ?? makeFakeCanvas();
      throw new Error(`unexpected tag: ${tag}`);
    },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: env.mediaDevices },
  });
  if (env.onCreateObjectURL) {
    URL.createObjectURL = env.onCreateObjectURL as typeof URL.createObjectURL;
  }
  if (env.onRevokeObjectURL) {
    URL.revokeObjectURL = env.onRevokeObjectURL as typeof URL.revokeObjectURL;
  }

  return fn().finally(() => {
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
    URL.createObjectURL = prevCreate;
    URL.revokeObjectURL = prevRevoke;
  });
}

describe("frame-capture resource & cleanup hardening", () => {
  it("startMediaFrameStream cleans up video, timer, listeners, and tracks on stop() and external track ended", async () => {
    const track = makeFakeTrack("live");
    const stream = makeFakeStream([track]);
    const video = makeFakeVideo();
    let endedNotified = 0;
    const frames: string[] = [];

    await withFakeBrowserEnv({ video }, async () => {
      const handle = await startMediaFrameStream(
        stream,
        async (b64) => {
          frames.push(b64);
          throw new Error("sink error should not reject unhandled");
        },
        500,
        { onEnded: () => { endedNotified += 1; } },
      );

      try {
        assert.equal(handle.active(), true);
        assert.equal(track.listenerCount("ended"), 1);
        // Let immediate tick settle and confirm gate is released despite sink throw
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(frames.length, 1);
        assert.equal(handle.gate.inflight, false);

        // Simulate browser native "Stop sharing" button ending the track
        track.emitEnded();
        assert.equal(handle.active(), false);
        assert.equal(endedNotified, 1);
        assert.equal(track.listenerCount("ended"), 0);
        assert.equal(track.stoppedCount, 1);
        assert.equal(video.srcObject, null);
        assert.ok(video.pausedCount >= 1);

        // Idempotent second stop does not double-stop or re-notify
        handle.stop();
        assert.equal(endedNotified, 1);
        assert.equal(track.stoppedCount, 1);
      } finally {
        handle.stop();
      }
    });
  });

  it("startMediaFrameStream returns inactive handle without leaking when track ends during video.play()", async () => {
    const track = makeFakeTrack("live");
    const stream = makeFakeStream([track]);
    let endedNotified = 0;
    const video = makeFakeVideo({
      playImpl: async () => {
        track.emitEnded();
      },
    });

    await withFakeBrowserEnv({ video }, async () => {
      const handle = await startMediaFrameStream(stream, () => {
        throw new Error("should not capture after track ended");
      }, 500, { onEnded: () => { endedNotified += 1; } });

      assert.equal(handle.active(), false);
      assert.equal(endedNotified, 1);
      assert.equal(track.listenerCount("ended"), 0);
      assert.equal(video.srcObject, null);
      assert.equal(track.stoppedCount, 1);
    });
  });

  it("captureCameraJpeg always detaches video and stops camera tracks on play() failure and tainted canvas", async () => {
    // Case 1: video.play() rejects
    const track1 = makeFakeTrack("live");
    const video1 = makeFakeVideo({
      playImpl: async () => {
        const err = new Error("play blocked");
        err.name = "AbortError";
        throw err;
      },
    });

    await withFakeBrowserEnv(
      {
        video: video1,
        mediaDevices: {
          getUserMedia: async () => makeFakeStream([track1]),
        },
      },
      async () => {
        const res = await captureCameraJpeg({ warmupMs: 0 });
        assert.deepEqual(res, { ok: false, error: "Camera capture was cancelled." });
        assert.equal(video1.srcObject, null);
        assert.ok(video1.pausedCount >= 1);
        assert.equal(track1.stoppedCount, 1);
      },
    );

    // Case 2: canvas.toDataURL throws SecurityError
    const track2 = makeFakeTrack("live");
    const video2 = makeFakeVideo();
    await withFakeBrowserEnv(
      {
        video: video2,
        canvas: makeFakeCanvas({ throwOnToDataURL: true }),
        mediaDevices: {
          getUserMedia: async () => makeFakeStream([track2]),
        },
      },
      async () => {
        const res = await captureCameraJpeg({ warmupMs: 0 });
        assert.deepEqual(res, { ok: false, error: "Could not capture a camera frame." });
        assert.equal(video2.srcObject, null);
        assert.equal(track2.stoppedCount, 1);
      },
    );

    // Case 3: cross-realm NotAllowedError in openCameraStream / openScreenStream
    await withFakeBrowserEnv(
      {
        video: makeFakeVideo(),
        mediaDevices: {
          getUserMedia: async () => {
            throw { name: "NotAllowedError" };
          },
          getDisplayMedia: async () => {
            throw { name: "AbortError" };
          },
        },
      },
      async () => {
        assert.deepEqual(await openCameraStream(), { ok: false, error: "Camera permission was denied." });
        assert.deepEqual(await openScreenStream(), {
          ok: false,
          error: "Screen share was cancelled or isn't available.",
        });
      },
    );
  });

  it("sampleVideoFrames revokes ObjectURL and detaches video on load timeout, seek error, and zero-seek short clips", async () => {
    const fakeFile = new Blob(["video"], { type: "video/mp4" }) as File;

    // Case 1: load stalls and hits timeout -> no hang, ObjectURL revoked, video detached
    const revoked1: string[] = [];
    const video1 = makeFakeVideo({ onSrcSet: () => { /* never fires loadeddata */ } });
    await withFakeBrowserEnv(
      {
        video: video1,
        onCreateObjectURL: () => "blob:stall-1",
        onRevokeObjectURL: (u) => revoked1.push(u),
      },
      async () => {
        const res = await sampleVideoFrames(fakeFile, 3, { loadTimeoutMs: 60, seekTimeoutMs: 60 });
        assert.deepEqual(res, { ok: false, error: "Could not read that video file." });
        assert.deepEqual(revoked1, ["blob:stall-1"]);
        assert.equal(video1.onloadeddata, null);
        assert.equal(video1.onerror, null);
        assert.equal(video1.src, "");
        assert.ok(video1.loadCount >= 1);
      },
    );

    // Case 2: seek fires error -> rejects cleanly, removes seek listeners, revokes ObjectURL
    const revoked2: string[] = [];
    const video2 = makeFakeVideo({
      duration: 2,
      onSrcSet: (v) => queueMicrotask(() => v.onloadeddata?.()),
      onCurrentTimeSet: (v) => queueMicrotask(() => v.emit("error")),
    });
    await withFakeBrowserEnv(
      {
        video: video2,
        onCreateObjectURL: () => "blob:seek-err-2",
        onRevokeObjectURL: (u) => revoked2.push(u),
      },
      async () => {
        const res = await sampleVideoFrames(fakeFile, 2, { loadTimeoutMs: 200, seekTimeoutMs: 200 });
        assert.deepEqual(res, { ok: false, error: "Could not read that video file." });
        assert.deepEqual(revoked2, ["blob:seek-err-2"]);
        assert.equal(video2.listenerCount("seeked"), 0);
        assert.equal(video2.listenerCount("error"), 0);
      },
    );

    // Case 3: ultra-short clip (duration 0.04s -> targetTime 0 == initial currentTime 0) does NOT hang waiting for seeked
    const revoked3: string[] = [];
    const video3 = makeFakeVideo({
      duration: 0.04,
      onSrcSet: (v) => queueMicrotask(() => v.onloadeddata?.()),
      onCurrentTimeSet: () => {
        throw new Error("should not seek when targetTime === currentTime");
      },
    });
    await withFakeBrowserEnv(
      {
        video: video3,
        canvas: makeFakeCanvas({ jpegBase64: "SHORTFRAME" }),
        onCreateObjectURL: () => "blob:short-3",
        onRevokeObjectURL: (u) => revoked3.push(u),
      },
      async () => {
        const res = await sampleVideoFrames(fakeFile, 3, { loadTimeoutMs: 200, seekTimeoutMs: 200 });
        assert.deepEqual(res, { ok: true, frames: ["SHORTFRAME"] });
        assert.deepEqual(revoked3, ["blob:short-3"]);
        assert.equal(video3.src, "");
      },
    );
  });

  it("handles non-finite/overflow timers, throwing createObjectURL, SSR navigator, and negative readTextFile maxChars", async () => {
    // SSR / missing navigator guards do not throw ReferenceError
    const origNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    try {
      Object.defineProperty(globalThis, "navigator", { value: undefined, configurable: true, writable: true });
      const camSnap = await captureCameraJpeg({ warmupMs: Number.NaN });
      assert.equal(camSnap.ok, false);
      const camStream = await openCameraStream();
      assert.equal(camStream.ok, false);
      const scrStream = await openScreenStream();
      assert.equal(scrStream.ok, false);
    } finally {
      if (origNav) Object.defineProperty(globalThis, "navigator", origNav);
    }

    // Throwing URL.createObjectURL returns { ok: false } instead of rejecting
    const fakeFile = new Blob(["bad"], { type: "video/mp4" }) as unknown as File;
    await withFakeBrowserEnv(
      {
        video: makeFakeVideo({ duration: 1 }),
        onCreateObjectURL: () => {
          throw new Error("createObjectURL failed");
        },
      },
      async () => {
        const res = await sampleVideoFrames(fakeFile, 2, {
          loadTimeoutMs: Number.POSITIVE_INFINITY,
          seekTimeoutMs: Number.NaN,
        });
        assert.deepEqual(res, { ok: false, error: "Could not read that video file." });
      },
    );

    // startMediaFrameStream clamps NaN / >32-bit intervalMs without crashing or tight-looping
    const video = makeFakeVideo({ duration: 1 });
    const stream = {
      getVideoTracks: () => [{ readyState: "live", stop() {}, addEventListener() {}, removeEventListener() {} }],
      getTracks: () => [{ readyState: "live", stop() {}, addEventListener() {}, removeEventListener() {} }],
    } as unknown as MediaStream;
    await withFakeBrowserEnv({ video, canvas: makeFakeCanvas({ jpegBase64: "FRAME" }) }, async () => {
      const handle = await startMediaFrameStream(stream, () => undefined, Number.NaN);
      assert.equal(handle.active(), true);
      handle.stop();
      assert.equal(handle.active(), false);
    });

    // readTextFile clamps negative / NaN maxChars to 0 instead of slicing from end
    const origFR = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
    try {
      class FakeFileReader {
        result: string | null = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        readAsText() {
          this.result = "hello world";
          queueMicrotask(() => this.onload?.());
        }
      }
      Object.defineProperty(globalThis, "FileReader", { value: FakeFileReader, configurable: true, writable: true });
      assert.equal(await readTextFile(fakeFile, -5), "");
      assert.equal(await readTextFile(fakeFile, Number.NaN), "");
      assert.equal(await readTextFile(fakeFile, 5), "hello");
      assert.equal(await readTextFile(fakeFile, Number.POSITIVE_INFINITY), "hello world");
    } finally {
      if (origFR) Object.defineProperty(globalThis, "FileReader", origFR);
      else delete (globalThis as Record<string, unknown>).FileReader;
    }
  });

  it("startMediaFrameStream handles sync/non-Promise video.play() and stops tracks on setup throw", async () => {
    // 1) video.play() throws synchronously -> stream still starts and cleans up cleanly
    const t1 = makeFakeTrack("live");
    const throwingPlayVideo = makeFakeVideo({ duration: 1 });
    (throwingPlayVideo as unknown as { play: () => unknown }).play = () => {
      throw new Error("sync play error");
    };
    await withFakeBrowserEnv(
      { video: throwingPlayVideo, canvas: makeFakeCanvas({ jpegBase64: "FRAME_SYNC_PLAY" }) },
      async () => {
        const frames: string[] = [];
        const handle = await startMediaFrameStream(makeFakeStream([t1]), (b64) => {
          frames.push(b64);
        });
        assert.equal(handle.active(), true);
        assert.deepEqual(frames, ["FRAME_SYNC_PLAY"]);
        handle.stop();
        assert.equal(handle.active(), false);
        assert.equal(t1.stoppedCount, 1);
      },
    );

    // 2) video.srcObject setter throws synchronously -> stream tracks are still stopped
    const t2 = makeFakeTrack("live");
    const badSrcVideo = makeFakeVideo({ duration: 1 });
    Object.defineProperty(badSrcVideo, "srcObject", {
      configurable: true,
      set() {
        throw new Error("srcObject failed");
      },
    });
    await withFakeBrowserEnv({ video: badSrcVideo, canvas: makeFakeCanvas({ jpegBase64: "X" }) }, async () => {
      await assert.rejects(() => startMediaFrameStream(makeFakeStream([t2]), () => undefined), /srcObject failed/);
      assert.equal(t2.stoppedCount, 1);
    });
  });

  it("sampleVideoFrames clears load timer immediately when el.src setter throws synchronously", async () => {
    const fakeFile = new File(["bad"], "bad.mp4", { type: "video/mp4" });
    const badSrcVideo = makeFakeVideo({
      duration: 2,
      onSrcSet() {
        throw new Error("sync src failure");
      },
    });

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const activeTimers = new Set<unknown>();
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      const id = origSetTimeout(...args);
      activeTimers.add(id);
      return id;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id: Parameters<typeof clearTimeout>[0]) => {
      activeTimers.delete(id);
      return origClearTimeout(id);
    }) as typeof clearTimeout;

    try {
      await withFakeBrowserEnv({ video: badSrcVideo, canvas: makeFakeCanvas({ jpegBase64: "X" }) }, async () => {
        const res = await sampleVideoFrames(fakeFile, 2, { loadTimeoutMs: 60_000 });
        assert.deepEqual(res, { ok: false, error: "Could not read that video file." });
        assert.equal(activeTimers.size, 0, "load timeout must be cleared on sync el.src throw");
      });
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  });

  it("sampleVideoFrames clears seek timer and listeners when el.currentTime setter throws synchronously", async () => {
    const fakeFile = new File(["bad"], "bad-seek.mp4", { type: "video/mp4" });
    let seekTriggered = false;
    const badSeekVideo = makeFakeVideo({
      duration: 4,
      onSrcSet(v) {
        queueMicrotask(() => v.onloadeddata?.());
      },
      onCurrentTimeSet() {
        seekTriggered = true;
        throw new Error("sync seek failure");
      },
    });

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const activeTimers = new Set<unknown>();
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      const id = origSetTimeout(...args);
      activeTimers.add(id);
      return id;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id: Parameters<typeof clearTimeout>[0]) => {
      activeTimers.delete(id);
      return origClearTimeout(id);
    }) as typeof clearTimeout;

    try {
      await withFakeBrowserEnv({ video: badSeekVideo, canvas: makeFakeCanvas({ jpegBase64: "X" }) }, async () => {
        const res = await sampleVideoFrames(fakeFile, 2, { loadTimeoutMs: 5_000, seekTimeoutMs: 60_000 });
        assert.equal(seekTriggered, true);
        assert.deepEqual(res, { ok: false, error: "Could not read that video file." });
        assert.equal(activeTimers.size, 0, "seek timeout must be cleared on sync currentTime throw");
        assert.equal(badSeekVideo.listenerCount("seeked"), 0, "seeked listener must be removed");
        assert.equal(badSeekVideo.listenerCount("error"), 0, "error listener must be removed");
      });
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  });
});
