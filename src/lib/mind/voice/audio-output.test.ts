import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_AUDIO_PCM_BYTES,
  MAX_MPEG_BASE64_CHARS,
  MAX_PCM_BASE64_CHARS,
  MAX_QUEUED_AUDIO_SOURCES,
  SharedAudioOutput,
} from "./audio-output.ts";

describe("SharedAudioOutput", () => {
  it("interrupt clears playing state without throwing when nothing is queued", () => {
    const out = new SharedAudioOutput();
    assert.equal(out.isPlaying, false);
    out.interrupt();
    assert.equal(out.isPlaying, false);
  });

  it("interrupt resolves an in-flight playMpegBase64 await (Speak cutoff)", async () => {
    const out = new SharedAudioOutput();
    // Minimal valid-looking base64 so decode succeeds; Audio may not exist in node.
    const AudioStub = class {
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      src = "";
      play() {
        return new Promise<void>(() => {
          /* never resolves — interrupt must finish the SharedAudioOutput promise */
        });
      }
      pause() {}
      removeAttribute() {}
      load() {}
    };
    const g = globalThis as unknown as { Audio?: typeof Audio; URL?: typeof URL; Blob?: typeof Blob };
    const prevAudio = g.Audio;
    const prevURL = g.URL;
    const prevBlob = g.Blob;
    g.Audio = AudioStub as unknown as typeof Audio;
    g.URL = {
      createObjectURL: () => "blob:test",
      revokeObjectURL: () => undefined,
    } as unknown as typeof URL;
    g.Blob = class {
      constructor(_parts?: unknown[], _opts?: unknown) {}
    } as unknown as typeof Blob;

    try {
      const pending = out.playMpegBase64(Buffer.from("ID3").toString("base64"));
      // Allow play() to start
      await Promise.resolve();
      assert.equal(out.isPlaying, true);
      out.interrupt();
      await Promise.race([
        pending,
        new Promise((_, reject) => setTimeout(() => reject(new Error("playMpeg did not settle after interrupt")), 500)),
      ]);
      assert.equal(out.isPlaying, false);
    } finally {
      g.Audio = prevAudio;
      g.URL = prevURL;
      g.Blob = prevBlob;
    }
  });

  it("playPcm16 ignores empty / 1-byte buffers without calling createBuffer", async () => {
    const out = new SharedAudioOutput();
    await out.playPcm16(new Uint8Array(0));
    await out.playPcm16(new Uint8Array([42]));
    assert.equal(out.isPlaying, false);
  });

  it("interrupt during suspended AudioContext resume aborts without sticking isPlaying", async () => {
    let resolveResume!: () => void;
    let startCalls = 0;
    const FakeCtx = class {
      state = "suspended";
      destination = {};
      resume() {
        return new Promise<void>((resolve) => {
          resolveResume = () => {
            this.state = "running";
            resolve();
          };
        });
      }
      createBuffer(_ch: number, len: number) {
        return { getChannelData: () => new Float32Array(len) };
      }
      createBufferSource() {
        return {
          buffer: null,
          onended: null as (() => void) | null,
          connect() {},
          start() { startCalls++; },
          stop() {},
        };
      }
    };
    const g = globalThis as unknown as { AudioContext?: unknown };
    const prevCtx = g.AudioContext;
    g.AudioContext = FakeCtx;
    try {
      const out = new SharedAudioOutput();
      const pending = out.playPcm16(new Uint8Array([0, 0, 1, 0]));
      await Promise.resolve();
      out.interrupt();
      resolveResume();
      await pending;
      assert.equal(startCalls, 0);
      assert.equal(out.isPlaying, false);
    } finally {
      g.AudioContext = prevCtx;
    }
  });

  it("interrupt settles an in-flight playPcm16 promise and clears isPlaying", async () => {
    let stopped = false;
    const FakeCtx = class {
      state = "running";
      destination = {};
      createBuffer(_ch: number, len: number) {
        return { getChannelData: () => new Float32Array(len) };
      }
      createBufferSource() {
        return {
          buffer: null,
          onended: null as (() => void) | null,
          connect() {},
          start() {},
          stop() { stopped = true; },
        };
      }
    };
    const g = globalThis as unknown as { AudioContext?: unknown };
    const prevCtx = g.AudioContext;
    g.AudioContext = FakeCtx;
    try {
      const out = new SharedAudioOutput();
      const pending = out.playPcm16(new Uint8Array([0, 0, 1, 0]));
      await Promise.resolve();
      assert.equal(out.isPlaying, true);
      out.interrupt();
      await Promise.race([
        pending,
        new Promise((_, reject) => setTimeout(() => reject(new Error("playPcm16 did not settle after interrupt")), 500)),
      ]);
      assert.equal(stopped, true);
      assert.equal(out.isPlaying, false);
    } finally {
      g.AudioContext = prevCtx;
    }
  });

  it("overlapping playMpegBase64 stops prior Audio, revokes its URL, and settles its promise", async () => {
    const revoked: string[] = [];
    let urlSeq = 0;
    const AudioStub = class {
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      paused = false;
      play() { return new Promise<void>(() => {}); }
      pause() { this.paused = true; }
      removeAttribute() {}
      load() {}
    };
    const g = globalThis as unknown as { Audio?: typeof Audio; URL?: typeof URL; Blob?: typeof Blob };
    const prevAudio = g.Audio;
    const prevURL = g.URL;
    const prevBlob = g.Blob;
    g.Audio = AudioStub as unknown as typeof Audio;
    g.URL = {
      createObjectURL: () => `blob:test-${++urlSeq}`,
      revokeObjectURL: (u: string) => { revoked.push(u); },
    } as unknown as typeof URL;
    g.Blob = class {
      constructor(_parts?: unknown[], _opts?: unknown) {}
    } as unknown as typeof Blob;
    try {
      const out = new SharedAudioOutput();
      const p1 = out.playMpegBase64(Buffer.from("ID3").toString("base64"));
      await Promise.resolve();
      const p2 = out.playMpegBase64(Buffer.from("ID3").toString("base64"));
      await Promise.race([
        p1,
        new Promise((_, reject) => setTimeout(() => reject(new Error("first playMpeg did not settle")), 500)),
      ]);
      assert.deepEqual(revoked, ["blob:test-1"]);
      assert.equal(out.isPlaying, true);
      out.interrupt();
      await p2;
      assert.deepEqual(revoked, ["blob:test-1", "blob:test-2"]);
      assert.equal(out.isPlaying, false);
    } finally {
      g.Audio = prevAudio;
      g.URL = prevURL;
      g.Blob = prevBlob;
    }
  });

  it("handles malformed base64, non-Uint8Array PCM, throwing onEnded, and non-Promise Audio.play safely", async () => {
    const out = new SharedAudioOutput();
    // Malformed / empty base64 and non-Uint8Array inputs are no-ops
    await out.playPcm16Base64("!!!not-base64!!!");
    await out.playPcm16Base64("   ");
    await out.playPcm16(null as unknown as Uint8Array);
    await out.playMpegBase64("!!!not-base64!!!");
    await out.playMpegBase64("");
    assert.equal(out.isPlaying, false);

    // Non-Promise Audio.play() + throwing onEnded listener + interrupt suppresses onEnded
    let endedCalls = 0;
    out.setEndedListener(() => {
      endedCalls++;
      throw new Error("boom listener");
    });
    const revoked: string[] = [];
    let activeAudio: { onended: (() => void) | null } | null = null;
    const AudioStub = class {
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        activeAudio = this;
      }
      play() {
        return undefined; // non-Promise play()
      }
      pause() {}
      removeAttribute() {}
      load() {}
    };
    const g = globalThis as unknown as { Audio?: typeof Audio; URL?: typeof URL; Blob?: typeof Blob };
    const prevAudio = g.Audio;
    const prevURL = g.URL;
    const prevBlob = g.Blob;
    g.Audio = AudioStub as unknown as typeof Audio;
    g.URL = {
      createObjectURL: () => "blob:non-promise",
      revokeObjectURL: (u: string) => { revoked.push(u); },
    } as unknown as typeof URL;
    g.Blob = class {
      constructor(_parts?: unknown[], _opts?: unknown) {}
    } as unknown as typeof Blob;
    try {
      const p1 = out.playMpegBase64(Buffer.from("ID3").toString("base64"));
      await Promise.resolve();
      out.interrupt();
      await p1;
      assert.equal(endedCalls, 0); // interrupt does not fire onEnded

      const p2 = out.playMpegBase64(Buffer.from("ID3").toString("base64"));
      await Promise.resolve();
      (activeAudio as unknown as { onended?: () => void })?.onended?.();
      await p2;
      assert.equal(endedCalls, 1); // natural completion fires onEnded and survives throw
      assert.equal(out.isPlaying, false);
      assert.equal(revoked.length, 2);
    } finally {
      g.Audio = prevAudio;
      g.URL = prevURL;
      g.Blob = prevBlob;
    }
  });

  it("stop() keeps isPlaying true while htmlAudio is active and mpeg finish defers onEnded while PCM plays", async () => {
    let endedCalls = 0;
    let activeAudio: { onended: (() => void) | null } | null = null;
    let activeSource: { onended: (() => void) | null } | null = null;
    const AudioStub = class {
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() { activeAudio = this; }
      play() { return Promise.resolve(); }
      pause() {}
      removeAttribute() {}
      load() {}
    };
    const FakeCtx = class {
      state = "running";
      destination = {};
      createBuffer(_ch: number, len: number) { return { getChannelData: () => new Float32Array(len) }; }
      createBufferSource() {
        const node = {
          buffer: null,
          onended: null as (() => void) | null,
          connect() {},
          start() {},
          stop() {},
        };
        activeSource = node;
        return node;
      }
    };
    const g = globalThis as unknown as {
      Audio?: typeof Audio;
      URL?: typeof URL;
      Blob?: typeof Blob;
      AudioContext?: unknown;
    };
    const prevAudio = g.Audio;
    const prevURL = g.URL;
    const prevBlob = g.Blob;
    const prevCtx = g.AudioContext;
    g.Audio = AudioStub as unknown as typeof Audio;
    g.URL = {
      createObjectURL: () => "blob:coexist",
      revokeObjectURL: () => undefined,
    } as unknown as typeof URL;
    g.Blob = class { constructor(_parts?: unknown[], _opts?: unknown) {} } as unknown as typeof Blob;
    g.AudioContext = FakeCtx;
    try {
      const out = new SharedAudioOutput();
      out.setEndedListener(() => { endedCalls++; });
      const mpegPending = out.playMpegBase64(Buffer.from("ID3").toString("base64"));
      await Promise.resolve();
      // stop() only stops PCM sources; htmlAudio is still playing so isPlaying remains true.
      out.stop();
      assert.equal(out.isPlaying, true);

      // Start a PCM buffer alongside htmlAudio; when htmlAudio ends, PCM is still playing so onEnded must wait.
      const pcmPending = out.playPcm16(new Uint8Array([0, 0, 1, 0]));
      await Promise.resolve();
      (activeAudio as unknown as { onended?: () => void })?.onended?.();
      await mpegPending;
      assert.equal(out.isPlaying, true);
      assert.equal(endedCalls, 0);

      (activeSource as unknown as { onended?: () => void })?.onended?.();
      await pcmPending;
      assert.equal(out.isPlaying, false);
      assert.equal(endedCalls, 1);
    } finally {
      g.Audio = prevAudio;
      g.URL = prevURL;
      g.Blob = prevBlob;
      g.AudioContext = prevCtx;
    }
  });

  it("schedules streaming playPcm16 chunks sequentially via nextStartTime, disconnects sources, and resets on interrupt", async () => {
    const startedAt: Array<number | undefined> = [];
    let disconnects = 0;
    const sources: Array<{ onended: (() => void) | null }> = [];
    let currentTime = 1.0;
    const FakeCtx = class {
      state = "running";
      destination = {};
      get currentTime() { return currentTime; }
      createBuffer(_ch: number, len: number, sr: number) {
        return {
          duration: len / sr,
          getChannelData: () => new Float32Array(len),
        };
      }
      createBufferSource() {
        const node = {
          buffer: null,
          onended: null as (() => void) | null,
          connect() {},
          disconnect() { disconnects++; },
          start(when?: number) { startedAt.push(when); },
          stop() {},
        };
        sources.push(node);
        return node;
      }
    };
    const g = globalThis as unknown as { AudioContext?: unknown };
    const prevCtx = g.AudioContext;
    g.AudioContext = FakeCtx;
    try {
      const out = new SharedAudioOutput();
      // 2400 samples at 24 kHz = 0.1 s per chunk
      const chunk = new Uint8Array(2400 * 2);
      const p1 = out.playPcm16(chunk, { sampleRate: 24000 });
      const p2 = out.playPcm16(chunk, { sampleRate: 24000 });
      await Promise.resolve();
      assert.equal(startedAt.length, 2);
      assert.ok(Math.abs((startedAt[0] ?? 0) - 1.0) < 1e-6);
      assert.ok(Math.abs((startedAt[1] ?? 0) - 1.1) < 1e-6);

      // Interrupt resets nextStartTime and disconnects both active sources.
      out.interrupt();
      await Promise.all([p1, p2]);
      assert.equal(disconnects, 2);

      // After interrupt, next chunk schedules immediately at currentTime (1.05), not stale 1.2.
      currentTime = 1.05;
      const p3 = out.playPcm16(chunk, { sampleRate: 24000 });
      await Promise.resolve();
      assert.ok(Math.abs((startedAt[2] ?? 0) - 1.05) < 1e-6);
      sources[2]!.onended?.();
      await p3;
      assert.equal(disconnects, 3);
    } finally {
      g.AudioContext = prevCtx;
    }
  });

  it("dispose() interrupts active playback, closes the AudioContext, and allows fresh re-creation", async () => {
    let createdCount = 0;
    let closeCalls = 0;
    const FakeCtx = class {
      state = "running";
      destination = {};
      currentTime = 0;
      constructor() { createdCount++; }
      createBuffer(_ch: number, len: number, sr: number) {
        return { duration: len / sr, getChannelData: () => new Float32Array(len) };
      }
      createBufferSource() {
        return {
          buffer: null,
          onended: null as (() => void) | null,
          connect() {},
          disconnect() {},
          start() {},
          stop() {},
        };
      }
      close() {
        closeCalls++;
        this.state = "closed";
        return Promise.resolve();
      }
    };
    const g = globalThis as unknown as { AudioContext?: unknown };
    const prevCtx = g.AudioContext;
    g.AudioContext = FakeCtx;
    try {
      const out = new SharedAudioOutput();
      const p1 = out.playPcm16(new Uint8Array([0, 0, 1, 0]));
      await Promise.resolve();
      assert.equal(out.isPlaying, true);
      assert.equal(createdCount, 1);

      out.dispose();
      await p1;
      assert.equal(out.isPlaying, false);
      assert.equal(closeCalls, 1);

      // Subsequent playback creates a fresh AudioContext cleanly.
      const p2 = out.playPcm16(new Uint8Array([0, 0, 1, 0]));
      await Promise.resolve();
      assert.equal(createdCount, 2);
      out.dispose();
      await p2;
      assert.equal(closeCalls, 2);
    } finally {
      g.AudioContext = prevCtx;
    }
  });

  it("ensureCtx() resets nextStartTime and resolves stale sources when replacing an externally closed AudioContext", async () => {
    const contexts: Array<{ state: string; currentTime: number }> = [];
    const startedAt: number[] = [];
    const sources: Array<{ onended: (() => void) | null; stopped: boolean; disconnected: boolean }> = [];
    const FakeCtx = class {
      state = "running";
      destination = {};
      currentTime: number;
      constructor() {
        this.currentTime = contexts.length === 0 ? 10.0 : 0;
        contexts.push(this);
      }
      createBuffer(_ch: number, len: number, sr: number) {
        return { duration: len / sr, getChannelData: () => new Float32Array(len) };
      }
      createBufferSource() {
        const src = {
          buffer: null,
          onended: null as (() => void) | null,
          stopped: false,
          disconnected: false,
          connect() {},
          disconnect() { this.disconnected = true; },
          start(when?: number) { startedAt.push(when ?? 0); },
          stop() { this.stopped = true; },
        };
        sources.push(src);
        return src;
      }
      close() {
        this.state = "closed";
        return Promise.resolve();
      }
    };
    const g = globalThis as unknown as { AudioContext?: unknown };
    const prevCtx = g.AudioContext;
    g.AudioContext = FakeCtx;
    try {
      const out = new SharedAudioOutput();
      let endedCalls = 0;
      out.setEndedListener(() => { endedCalls++; });
      const chunk = new Uint8Array(2400 * 2); // 0.1 s at 24 kHz
      const p1 = out.playPcm16(chunk, { sampleRate: 24000 });
      await Promise.resolve();
      assert.equal(contexts.length, 1);
      assert.ok(Math.abs((startedAt[0] ?? -1) - 10.0) < 1e-6);

      // Simulate external AudioContext closure (e.g. OS audio device reset) without calling dispose().
      contexts[0]!.state = "closed";

      const p2 = out.playPcm16(chunk, { sampleRate: 24000 });
      await p1; // stale source promise from dead context must resolve immediately
      assert.equal(contexts.length, 2);
      assert.equal(sources[0]!.stopped, true);
      assert.equal(sources[0]!.disconnected, true);
      assert.equal(endedCalls, 0);
      // Fresh context schedules at 0, not stuck on old context's 10.1 timeline.
      assert.ok(Math.abs((startedAt[1] ?? -1) - 0) < 1e-6);
      assert.equal(out.isPlaying, true);

      sources[1]!.onended?.();
      await p2;
      assert.equal(out.isPlaying, false);
      assert.equal(endedCalls, 1);
    } finally {
      g.AudioContext = prevCtx;
    }
  });

  it("playPcm16 isolates synchronous ctx.resume() throws and aborts if ctx closes during resume", async () => {
    let resumeBehavior: "throw" | "close" = "throw";
    let createBufferCalls = 0;
    let lastSource: { onended: (() => void) | null } | null = null;
    const FakeCtx = class {
      state = "suspended";
      currentTime = 0;
      destination = {};
      resume() {
        if (resumeBehavior === "throw") {
          throw new Error("sync resume boom");
        }
        this.state = "closed";
        return Promise.resolve();
      }
      createBuffer(_ch: number, len: number, sr: number) {
        createBufferCalls++;
        return { duration: len / sr, getChannelData: () => new Float32Array(len) };
      }
      createBufferSource() {
        const src = {
          buffer: null,
          onended: null as (() => void) | null,
          connect() {},
          disconnect() {},
          start() {},
          stop() {},
        };
        lastSource = src;
        return src;
      }
      close() {
        this.state = "closed";
        return Promise.resolve();
      }
    };
    const g = globalThis as unknown as { AudioContext?: unknown };
    const prevCtx = g.AudioContext;
    g.AudioContext = FakeCtx;
    try {
      const out = new SharedAudioOutput();
      // Sync throw from ctx.resume() should not reject playPcm16; playback still proceeds.
      const p1 = out.playPcm16(new Uint8Array([0, 0, 1, 0]));
      await Promise.resolve();
      assert.equal(createBufferCalls, 1);
      assert.equal(out.isPlaying, true);
      lastSource!.onended?.();
      await p1;
      assert.equal(out.isPlaying, false);

      // If ctx becomes closed during resume, playPcm16 aborts cleanly before createBuffer.
      resumeBehavior = "close";
      await out.playPcm16(new Uint8Array([0, 0, 1, 0]));
      assert.equal(createBufferCalls, 1);
      assert.equal(out.isPlaying, false);
    } finally {
      g.AudioContext = prevCtx;
    }
  });

  it("stopHtmlAudio still clears src and calls load() when audio.pause() throws", async () => {
    let removedSrc = false;
    let loadCalls = 0;
    const prevAudio = globalThis.Audio;
    const prevCreate = URL.createObjectURL;
    const prevRevoke = URL.revokeObjectURL;
    URL.createObjectURL = () => "blob:throwing-pause";
    URL.revokeObjectURL = () => {};
    (globalThis as unknown as { Audio: unknown }).Audio = class {
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play() { return Promise.resolve(); }
      pause() { throw new Error("pause boom"); }
      removeAttribute(attr: string) { if (attr === "src") removedSrc = true; }
      load() { loadCalls++; }
    };
    try {
      const out = new SharedAudioOutput();
      const pending = out.playMpegBase64("AAAA");
      assert.equal(out.isPlaying, true);
      out.stopHtmlAudio();
      await pending;
      assert.equal(out.isPlaying, false);
      assert.equal(removedSrc, true);
      assert.equal(loadCalls, 1);
    } finally {
      globalThis.Audio = prevAudio;
      URL.createObjectURL = prevCreate;
      URL.revokeObjectURL = prevRevoke;
    }
  });

  it("handles hostile ctx.state/format getters, throwing source.onended setters, and ctx replacement during resume (cycle 695)", async () => {
    const g = globalThis as unknown as { AudioContext?: unknown };
    const prevCtx = g.AudioContext;
    let ctxCount = 0;
    let stopCalls = 0;
    let disconnectCalls = 0;
    let resolveFirstResume!: () => void;
    let firstCtxCreateBuffer = 0;

    g.AudioContext = class {
      readonly id = ++ctxCount;
      private _state = this.id === 1 ? "suspended" : "running";
      currentTime = 0;
      destination = {};
      get state() {
        if (this.id === 2 && this._state === "throw") {
          throw new Error("hostile state getter");
        }
        return this._state;
      }
      setState(s: string) {
        this._state = s;
      }
      resume() {
        if (this.id === 1) {
          return new Promise<void>((res) => {
            resolveFirstResume = () => {
              this._state = "running";
              res();
            };
          });
        }
        return Promise.resolve();
      }
      createBuffer(_ch: number, len: number, sr: number) {
        if (this.id === 1) firstCtxCreateBuffer++;
        return { duration: len / sr, getChannelData: () => new Float32Array(len) };
      }
      createBufferSource() {
        let onendedFn: (() => void) | null = null;
        return {
          buffer: null,
          get onended() {
            return onendedFn;
          },
          set onended(fn: (() => void) | null) {
            if (fn === null) throw new Error("hostile onended setter");
            onendedFn = fn;
          },
          connect() {},
          disconnect() {
            disconnectCalls++;
          },
          start() {},
          stop() {
            stopCalls++;
          },
        };
      }
      close() {
        this._state = "closed";
        return Promise.resolve();
      }
    };

    try {
      const out = new SharedAudioOutput();
      const hostileFormat = {
        get sampleRate(): number {
          throw new Error("hostile sampleRate");
        },
      };
      // Start PCM on ctx #1 (suspended)
      const p1 = out.playPcm16(new Uint8Array(8), hostileFormat);
      // Dispose replaces ctx #1 while p1 is still awaiting resume
      out.dispose();
      // Start PCM on ctx #2 while p1's resume resolves
      const p2 = out.playPcm16(new Uint8Array(8), { sampleRate: 24000 });
      resolveFirstResume();
      await p1;
      assert.equal(firstCtxCreateBuffer, 0, "stale ctx #1 must not schedule audio after dispose");

      // Stop with hostile source.onended = null setter must still stop, disconnect once, and settle p2
      out.stop();
      await p2;
      assert.equal(stopCalls, 1);
      assert.equal(disconnectCalls, 1);
      assert.equal(out.isPlaying, false);
    } finally {
      g.AudioContext = prevCtx;
    }
  });

  it("playMpegBase64 revokes blob URL and resolves even if audio.onended setter throws (cycle 695)", async () => {
    const prevAudio = globalThis.Audio;
    const prevCreate = URL.createObjectURL;
    const prevRevoke = URL.revokeObjectURL;
    const revoked: string[] = [];
    URL.createObjectURL = () => "blob:hostile-mpeg";
    URL.revokeObjectURL = (u: string) => {
      revoked.push(u);
    };
    let onEndedCb: (() => void) | null = null;
    (globalThis as unknown as { Audio: unknown }).Audio = class {
      get onended() {
        return onEndedCb;
      }
      set onended(fn: (() => void) | null) {
        if (fn === null) throw new Error("hostile audio.onended setter");
        onEndedCb = fn;
      }
      set onerror(_fn: (() => void) | null) {}
      play() {
        return Promise.resolve();
      }
      pause() {}
      removeAttribute() {}
      load() {}
    };
    try {
      const out = new SharedAudioOutput();
      const pending = out.playMpegBase64("AAAA");
      assert.equal(out.isPlaying, true);
      onEndedCb?.();
      await pending;
      assert.equal(out.isPlaying, false);
      assert.deepEqual(revoked, ["blob:hostile-mpeg"]);
    } finally {
      globalThis.Audio = prevAudio;
      URL.createObjectURL = prevCreate;
      URL.revokeObjectURL = prevRevoke;
    }
  });

  it("drops oversized PCM/MPEG payloads and enforces MAX_QUEUED_AUDIO_SOURCES cap (cycle 748)", async () => {
    const g = globalThis as unknown as { AudioContext?: unknown };
    const prevCtx = g.AudioContext;
    const prevAudio = globalThis.Audio;
    let createBufferCalls = 0;
    let audioCtorCalls = 0;

    g.AudioContext = class {
      state = "running";
      currentTime = 0;
      destination = {};
      createBuffer(_ch: number, len: number, sr: number) {
        createBufferCalls++;
        return { duration: len / sr, getChannelData: () => new Float32Array(len) };
      }
      createBufferSource() {
        return {
          buffer: null,
          onended: null as (() => void) | null,
          connect() {},
          disconnect() {},
          start() {},
          stop() {},
        };
      }
      close() {
        return Promise.resolve();
      }
    };
    (globalThis as unknown as { Audio: unknown }).Audio = class {
      constructor() {
        audioCtorCalls++;
      }
    };

    try {
      const out = new SharedAudioOutput();
      await out.playPcm16(new Uint8Array(MAX_AUDIO_PCM_BYTES + 2));
      await out.playPcm16Base64("A".repeat(MAX_PCM_BASE64_CHARS + 4));
      await out.playMpegBase64("A".repeat(MAX_MPEG_BASE64_CHARS + 4));
      assert.equal(createBufferCalls, 0);
      assert.equal(audioCtorCalls, 0);
      assert.equal(out.isPlaying, false);

      // Fill queue up to MAX_QUEUED_AUDIO_SOURCES; extra chunk must be dropped without creating a buffer
      const pending: Promise<void>[] = [];
      for (let i = 0; i < MAX_QUEUED_AUDIO_SOURCES; i++) {
        pending.push(out.playPcm16(new Uint8Array(4), { sampleRate: 24000 }));
      }
      assert.equal(createBufferCalls, MAX_QUEUED_AUDIO_SOURCES);
      await out.playPcm16(new Uint8Array(4), { sampleRate: 24000 });
      assert.equal(createBufferCalls, MAX_QUEUED_AUDIO_SOURCES);

      out.interrupt();
      await Promise.all(pending);
      assert.equal(out.isPlaying, false);
    } finally {
      g.AudioContext = prevCtx;
      (globalThis as unknown as { Audio: unknown }).Audio = prevAudio;
    }
  });

  it("advances nextStartTime before source.start and tears down cleanly when setup onended/onerror setters throw (cycle 748)", async () => {
    const g = globalThis as unknown as { AudioContext?: unknown };
    const prevCtx = g.AudioContext;
    const prevAudio = globalThis.Audio;
    const prevCreate = URL.createObjectURL;
    const prevRevoke = URL.revokeObjectURL;
    const startedAt: number[] = [];
    const revoked: string[] = [];
    let callIdx = 0;

    g.AudioContext = class {
      state = "running";
      currentTime = 1.0;
      destination = {};
      createBuffer(_ch: number, len: number, sr: number) {
        return { duration: len / sr, getChannelData: () => new Float32Array(len) };
      }
      createBufferSource() {
        const idx = callIdx++;
        if (idx === 0) {
          // Synchronous onended inside source.start must leave nextStartTime reset to 0, not 1.5
          return {
            buffer: null,
            onended: null as (() => void) | null,
            connect() {},
            disconnect() {},
            start(when = 0) {
              startedAt.push(when);
              this.onended?.();
            },
            stop() {},
          };
        }
        if (idx === 1) {
          // Second chunk after synchronous finish must start at currentTime (1.0), not stale 1.5
          return {
            buffer: null,
            onended: null as (() => void) | null,
            connect() {},
            disconnect() {},
            start(when = 0) {
              startedAt.push(when);
              this.onended?.();
            },
            stop() {},
          };
        }
        // Hostile source.onended setter during setup must not leak isPlaying or reject
        return {
          buffer: null,
          set onended(_fn: (() => void) | null) {
            throw new Error("hostile source setup onended setter");
          },
          connect() {},
          disconnect() {},
          start() {},
          stop() {},
        };
      }
      close() {
        return Promise.resolve();
      }
    };

    URL.createObjectURL = () => "blob:hostile-setup";
    URL.revokeObjectURL = (u: string) => {
      revoked.push(u);
    };
    (globalThis as unknown as { Audio: unknown }).Audio = class {
      set onended(_fn: (() => void) | null) {
        throw new Error("hostile audio setup onended setter");
      }
      set onerror(_fn: (() => void) | null) {}
      play() {
        return Promise.resolve();
      }
      pause() {}
      removeAttribute() {}
      load() {}
    };

    try {
      const out = new SharedAudioOutput();
      // 12,000 samples @ 24kHz = 0.5s duration
      await out.playPcm16(new Uint8Array(24_000), { sampleRate: 24000 });
      await out.playPcm16(new Uint8Array(24_000), { sampleRate: 24000 });
      assert.deepEqual(startedAt, [1.0, 1.0]);
      assert.equal(out.isPlaying, false);

      // Hostile setup source.onended setter must resolve and keep isPlaying false
      await out.playPcm16(new Uint8Array(8), { sampleRate: 24000 });
      assert.equal(out.isPlaying, false);

      // Hostile setup audio.onended setter must revoke blob URL, resolve, and clear isPlaying
      await out.playMpegBase64("AAAA");
      assert.equal(out.isPlaying, false);
      assert.deepEqual(revoked, ["blob:hostile-setup"]);
    } finally {
      g.AudioContext = prevCtx;
      (globalThis as unknown as { Audio: unknown }).Audio = prevAudio;
      URL.createObjectURL = prevCreate;
      URL.revokeObjectURL = prevRevoke;
    }
  });

  it("rejects array format objects and guards hostile or non-function global AudioContext getters (cycle 766)", async () => {
    const g = globalThis as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown };
    const prevDesc = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
    const prevWebkitDesc = Object.getOwnPropertyDescriptor(globalThis, "webkitAudioContext");

    let constructedRate = 0;
    const arrayFmt = Object.assign([], { sampleRate: 8000 });
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      get() {
        throw new Error("hostile AudioContext getter");
      },
    });
    Object.defineProperty(globalThis, "webkitAudioContext", {
      configurable: true,
      writable: true,
      value: class {
        state = "running";
        currentTime = 0;
        destination = {};
        constructor(opts?: { sampleRate?: number }) {
          constructedRate = opts?.sampleRate ?? 0;
        }
        createBuffer(_ch: number, len: number, sr: number) {
          return { duration: len / sr, getChannelData: () => new Float32Array(len) };
        }
        createBufferSource() {
          const src = {
            buffer: null,
            onended: null as (() => void) | null,
            connect() {},
            disconnect() {},
            start() {
              queueMicrotask(() => src.onended?.());
            },
            stop() {},
          };
          return src;
        }
        close() {
          return Promise.resolve();
        }
      },
    });

    try {
      const out = new SharedAudioOutput();
      // Array format must fall back to default 24000 Hz, and hostile AudioContext getter must fall back to webkitAudioContext
      await out.playPcm16(new Uint8Array(8), arrayFmt as unknown as { sampleRate: number });
      assert.equal(constructedRate, 24000);
      out.dispose();

      // Non-function webkitAudioContext must throw clear browser audio error instead of TypeError
      Object.defineProperty(globalThis, "webkitAudioContext", {
        configurable: true,
        writable: true,
        value: { notACtor: true },
      });
      await assert.rejects(
        () => out.playPcm16(new Uint8Array(8), { sampleRate: 24000 }),
        /no audio output/i,
      );
    } finally {
      if (prevDesc) Object.defineProperty(globalThis, "AudioContext", prevDesc);
      else delete g.AudioContext;
      if (prevWebkitDesc) Object.defineProperty(globalThis, "webkitAudioContext", prevWebkitDesc);
      else delete g.webkitAudioContext;
    }
  });
});
