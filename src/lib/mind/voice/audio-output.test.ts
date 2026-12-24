import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SharedAudioOutput } from "./audio-output.ts";

describe("SharedAudioOutput", () => {
  it("interrupt clears playing state without throwing when nothing is queued", () => {
    const out = new SharedAudioOutput();
    assert.equal(out.isPlaying, false);
    out.interrupt();
    assert.equal(out.isPlaying, false);
  });

  it("plays PCM chunks consecutively, changes gain during playback, and resets the timeline after interruption", async () => {
    const starts: number[] = [];
    const gain = { gain: { value: 1 }, connect() {} };
    const sources: { onended: (() => void) | null; stop(): void }[] = [];
    class TestContext {
      state = "running";
      currentTime = 5;
      destination = {};
      createGain() { return gain; }
      createBuffer() { return { duration: 0.25, getChannelData: () => new Float32Array(1) }; }
      createBufferSource() {
        const source = {
          onended: null as (() => void) | null,
          playbackRate: { value: 1 },
          connect(target: unknown) { assert.equal(target, gain); },
          start(time: number) { starts.push(time); },
          stop() { this.onended?.(); },
        };
        sources.push(source);
        return source;
      }
    }
    const original = globalThis.AudioContext;
    globalThis.AudioContext = TestContext as unknown as typeof AudioContext;
    try {
      const out = new SharedAudioOutput();
      const first = out.playPcm16(new Uint8Array(2));
      const second = out.playPcm16(new Uint8Array(2));
      assert.deepEqual(starts, [5, 5.25]);
      out.setOutputVolume(0);
      assert.equal(gain.gain.value, 0);
      out.interrupt();
      await Promise.all([first, second]);
      const third = out.playPcm16(new Uint8Array(2));
      assert.deepEqual(starts, [5, 5.25, 5]);
      sources[2].onended?.();
      await third;
    } finally {
      globalThis.AudioContext = original;
    }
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

  it("rejects when audio.play() is rejected (autoplay blocked)", async () => {
    const out = new SharedAudioOutput();
    const AudioStub = class {
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      src = "";
      play() {
        return Promise.reject(new DOMException("play() failed", "NotAllowedError"));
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
    g.URL = { createObjectURL: () => "blob:test", revokeObjectURL: () => undefined } as unknown as typeof URL;
    g.Blob = class { constructor(_parts?: unknown[], _opts?: unknown) {} } as unknown as typeof Blob;
    try {
      await assert.rejects(
        () => out.playMpegBase64(Buffer.from("ID3fake-audio-bytes-for-test").toString("base64")),
        /blocked|NotAllowedError|play\(\) failed/,
      );
      assert.equal(out.isPlaying, false);
    } finally {
      g.Audio = prevAudio;
      g.URL = prevURL;
      g.Blob = prevBlob;
    }
  });

  it("rejects when audio.play() does not return a promise", async () => {
    const out = new SharedAudioOutput();
    const AudioStub = class {
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      src = "";
      play() {
        return undefined;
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
    g.URL = { createObjectURL: () => "blob:test", revokeObjectURL: () => undefined } as unknown as typeof URL;
    g.Blob = class { constructor(_parts?: unknown[], _opts?: unknown) {} } as unknown as typeof Blob;
    try {
      await assert.rejects(
        () => out.playMpegBase64(Buffer.from("ID3").toString("base64")),
        /blocked playback/,
      );
      assert.equal(out.isPlaying, false);
    } finally {
      g.Audio = prevAudio;
      g.URL = prevURL;
      g.Blob = prevBlob;
    }
  });

  it("publishes a clock when MPEG playback is interrupted", async () => {
    const out = new SharedAudioOutput();
    const clocks: { playing: boolean; current: number; duration: number }[] = [];
    const stop = out.onClock((clock) => clocks.push(clock));
    const AudioStub = class {
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeupdate: (() => void) | null = null;
      currentTime = 0;
      duration = 1.2;
      src = "";
      play() {
        return Promise.resolve();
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
    g.URL = { createObjectURL: () => "blob:test", revokeObjectURL: () => undefined } as unknown as typeof URL;
    g.Blob = class { constructor(_parts?: unknown[], _opts?: unknown) {} } as unknown as typeof Blob;
    try {
      const pending = out.playMpegBase64(Buffer.from("ID3").toString("base64"));
      await Promise.resolve();
      out.interrupt();
      await pending;
      assert.equal(clocks.at(-1)?.playing, false);
      assert.ok(clocks.some((clock) => clock.playing));
    } finally {
      stop();
      g.Audio = prevAudio;
      g.URL = prevURL;
      g.Blob = prevBlob;
    }
  });
});

describe("temporary recorded-reply playback rate", () => {
  it("uses a temporary rate, applies changes to active MPEG and restores the saved fallback", async () => {
    const audio: { playbackRate: number; onended: (() => void) | null; onerror: (() => void) | null; play: () => Promise<void>; pause: () => void; removeAttribute: () => void; load: () => void } = { playbackRate: 1, onended: null, onerror: null, play: () => new Promise<void>(() => {}), pause: () => {}, removeAttribute: () => {}, load: () => {} };
    const oldAudio = globalThis.Audio;
    const oldCreate = URL.createObjectURL;
    const oldRevoke = URL.revokeObjectURL;
    globalThis.Audio = function () { return audio; } as unknown as typeof Audio;
    URL.createObjectURL = () => "blob:fixture";
    URL.revokeObjectURL = () => {};
    try {
      const out = new SharedAudioOutput();
      assert.equal(out.getReadAloudRate(1.15), 1.15);
      assert.equal(out.setReadAloudRate(3), true);
      const pending = out.playMpegBase64(Buffer.from("ID3").toString("base64"), { rate: out.getReadAloudRate(1) });
      assert.equal(audio?.playbackRate, 3);
      assert.equal(out.setReadAloudRate(1.75), true);
      assert.equal(audio?.playbackRate, 1.75);
      assert.equal(out.setReadAloudRate(4), false);
      assert.equal(audio?.playbackRate, 1.75);
      Object.defineProperty(audio, "playbackRate", { configurable: true, get: () => 1.75, set: () => { throw new Error("unsupported"); } });
      assert.equal(out.setReadAloudRate(3), false);
      assert.equal(out.getReadAloudRate(), 1.75);
      Object.defineProperty(audio, "playbackRate", { configurable: true, writable: true, value: 1.75 });
      assert.equal(out.setReadAloudRate(null, 1.15), true);
      assert.equal(audio?.playbackRate, 1.15);
      assert.equal(out.getReadAloudRate(1.15), 1.15);
      out.interrupt();
      await pending;
    } finally {
      globalThis.Audio = oldAudio; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke;
    }
  });
});

describe("unconfirmed playback speed changes", () => {
  it("rejects non-finite readback and attempts to restore an active player's prior rate", async () => {
    let rate = 1, bad = false, restoreAttempts = 0;
    const audio = { get playbackRate() { return bad ? NaN : rate; }, set playbackRate(value: number) { if (value === 3) { bad = true; return; } restoreAttempts++; bad = false; rate = value; }, onended: null, onerror: null, play: () => new Promise<void>(() => {}), pause() {}, removeAttribute() {}, load() {} };
    const oldAudio = globalThis.Audio, oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
    globalThis.Audio = function () { return audio; } as unknown as typeof Audio; URL.createObjectURL = () => "blob:rate"; URL.revokeObjectURL = () => {};
    try {
      const out = new SharedAudioOutput(); const pending = out.playMpegBase64("SUQz");
      assert.equal(out.setReadAloudRate(3), false); assert.equal(restoreAttempts, 1); assert.equal(rate, 1); assert.equal(out.getReadAloudRate(), 1);
      out.interrupt(); assert.equal(await pending, "interrupted");
    } finally { globalThis.Audio = oldAudio; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; }
  });

  it("attempts restoration when the browser changes the rate before throwing", async () => {
    let rate = 1, restores = 0;
    const audio = { get playbackRate() { return rate; }, set playbackRate(value: number) { rate = value; if (value === 3) throw new Error("failed after mutation"); restores++; }, onended: null, onerror: null, play: () => new Promise<void>(() => {}), pause() {}, removeAttribute() {}, load() {} };
    const oldAudio = globalThis.Audio, oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
    globalThis.Audio = function () { return audio; } as unknown as typeof Audio; URL.createObjectURL = () => "blob:rate"; URL.revokeObjectURL = () => {};
    try { const out = new SharedAudioOutput(); const pending = out.playMpegBase64("SUQz"); assert.equal(out.setReadAloudRate(3), false); assert.equal(rate, 1); assert.equal(restores, 1); assert.equal(out.getReadAloudRate(), 1); out.interrupt(); await pending; }
    finally { globalThis.Audio = oldAudio; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; }
  });

  it("does not start recorded playback if the requested speed cannot be read back", async () => {
    let played = 0, revoked = 0;
    const audio = { get playbackRate() { return NaN; }, set playbackRate(_value: number) {}, play() { played++; return Promise.resolve(); } };
    const oldAudio = globalThis.Audio, oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
    globalThis.Audio = function () { return audio; } as unknown as typeof Audio; URL.createObjectURL = () => "blob:rate"; URL.revokeObjectURL = () => { revoked++; };
    try { const out = new SharedAudioOutput(); await assert.rejects(out.playMpegBase64("SUQz", { rate: 3 }), /could not use that playback speed/); assert.equal(played, 0); assert.equal(revoked, 1); assert.equal(out.isPlaying, false); }
    finally { globalThis.Audio = oldAudio; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; }
  });
});

describe("recorded reply replacement", () => {
  it("stops and settles the previous detached player before a new reply starts", async () => {
    const audios: Array<{ onended: (() => void) | null; onerror: (() => void) | null; paused: boolean; pause(): void; play(): Promise<void>; removeAttribute(): void; load(): void }> = [];
    const oldAudio = globalThis.Audio, oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
    const revoked: string[] = [];
    const rejects: Array<(reason: Error) => void> = [];
    globalThis.Audio = function () {
      const audio = { onended: null, onerror: null, paused: false, pause() { this.paused = true; }, play: () => new Promise<void>((_, reject) => { rejects.push(reject); }), removeAttribute() {}, load() {} };
      audios.push(audio);
      return audio;
    } as unknown as typeof Audio;
    let urls = 0;
    URL.createObjectURL = () => `blob:${++urls}`;
    URL.revokeObjectURL = (url) => { revoked.push(url); };
    try {
      const out = new SharedAudioOutput();
      const first = out.playMpegBase64("SUQz");
      const second = out.playMpegBase64("SUQz");
      assert.equal(await first, "interrupted");
      assert.equal(audios[0].paused, true);
      assert.deepEqual(revoked, ["blob:1"]);
      assert.equal(out.isPlaying, true);
      rejects[0](new Error("late rejection after replacement"));
      await Promise.resolve();
      assert.equal(out.isPlaying, true, "a late failure from the old player must not stop the replacement");
      out.interrupt();
      assert.equal(await second, "interrupted");
      assert.equal(audios[1].paused, true);
      assert.deepEqual(revoked, ["blob:1", "blob:2"]);
      assert.equal(out.isPlaying, false);
    } finally { globalThis.Audio = oldAudio; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; }
  });

  it("cleans up when play throws synchronously", async () => {
    const oldAudio = globalThis.Audio, oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
    let revoked = 0;
    globalThis.Audio = class { play() { throw new Error("play failed"); } } as unknown as typeof Audio;
    URL.createObjectURL = () => "blob:fixture";
    URL.revokeObjectURL = () => { revoked++; };
    try {
      const out = new SharedAudioOutput();
      await assert.rejects(out.playMpegBase64("SUQz"), /play failed/);
      assert.equal(out.isPlaying, false);
      assert.equal(revoked, 1);
    } finally { globalThis.Audio = oldAudio; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; }
  });
});

describe("PCM playback start failures", () => {
  it("rejects a failed start, releases its playing state, and permits another chunk", async () => {
    let starts = 0;
    const sources: { onended: (() => void) | null }[] = [];
    class TestContext {
      state = "running"; currentTime = 1; destination = {};
      createGain() { return { gain: { value: 1 }, connect() {} }; }
      createBuffer() { return { duration: 0.1, getChannelData: () => new Float32Array(1) }; }
      createBufferSource() {
        const source = { onended: null as (() => void) | null, playbackRate: { value: 1 }, connect() {}, start() { if (++starts === 1) throw new Error("start failed"); }, stop() {} };
        sources.push(source); return source;
      }
    }
    const original = globalThis.AudioContext;
    globalThis.AudioContext = TestContext as unknown as typeof AudioContext;
    try {
      const out = new SharedAudioOutput();
      const clocks: boolean[] = [];
      const unsubscribe = out.onClock(clock => clocks.push(clock.playing));
      await assert.rejects(out.playPcm16(new Uint8Array(2)), /start failed/);
      assert.equal(out.isPlaying, false);
      assert.equal(clocks.at(-1), false);
      const next = out.playPcm16(new Uint8Array(2));
      assert.equal(out.isPlaying, true);
      sources[1].onended?.(); await next;
      assert.equal(out.isPlaying, false);
      unsubscribe();
    } finally { globalThis.AudioContext = original; }
  });

  it("does not mark another playing PCM chunk as stopped when one fails to start", async () => {
    let starts = 0;
    const sources: { onended: (() => void) | null }[] = [];
    class TestContext {
      state = "running"; currentTime = 1; destination = {};
      createGain() { return { gain: { value: 1 }, connect() {} }; }
      createBuffer() { return { duration: 0.1, getChannelData: () => new Float32Array(1) }; }
      createBufferSource() {
        const source = { onended: null as (() => void) | null, playbackRate: { value: 1 }, connect() {}, start() { if (++starts === 2) throw new Error("second failed"); }, stop() {} };
        sources.push(source); return source;
      }
    }
    const original = globalThis.AudioContext;
    globalThis.AudioContext = TestContext as unknown as typeof AudioContext;
    try {
      const out = new SharedAudioOutput();
      const first = out.playPcm16(new Uint8Array(2));
      await assert.rejects(out.playPcm16(new Uint8Array(2)), /second failed/);
      assert.equal(out.isPlaying, true);
      sources[0].onended?.(); await first;
      assert.equal(out.isPlaying, false);
    } finally { globalThis.AudioContext = original; }
  });
});

describe("PCM interruption settlement", () => {
  it("settles every interrupted chunk even if stop throws or never emits ended", async () => {
    let count = 0, disconnected = 0;
    const sources: { onended: (() => void) | null }[] = [];
    class TestContext {
      state = "running"; currentTime = 1; destination = {};
      createGain() { return { gain: { value: 1 }, connect() {} }; }
      createBuffer() { return { duration: 0.1, getChannelData: () => new Float32Array(1) }; }
      createBufferSource() {
        const shouldThrow = count++ === 0;
        const source = { onended: null as (() => void) | null, playbackRate: { value: 1 }, connect() {}, disconnect() { disconnected++; }, start() {}, stop() { if (shouldThrow) throw new Error("already stopped"); } };
        sources.push(source); return source;
      }
    }
    const original = globalThis.AudioContext;
    globalThis.AudioContext = TestContext as unknown as typeof AudioContext;
    try {
      const out = new SharedAudioOutput();
      let ended = 0; out.setEndedListener(() => { ended++; });
      const first = out.playPcm16(new Uint8Array(2));
      const second = out.playPcm16(new Uint8Array(2));
      out.interrupt();
      await Promise.race([Promise.all([first, second]), new Promise((_, reject) => setTimeout(() => reject(new Error("PCM chunks did not settle")), 500))]);
      assert.equal(out.isPlaying, false);
      assert.equal(disconnected, 2, "interruption disconnects sources even if stop fails");
      sources[0].onended?.(); sources[1].onended?.();
      assert.equal(ended, 0, "late ended events after interruption are not natural completions");
      const next = out.playPcm16(new Uint8Array(2));
      sources[2].onended?.(); await next;
      assert.equal(ended, 1);
    } finally { globalThis.AudioContext = original; }
  });
});

describe("recorded playback completion", () => {
  it("distinguishes natural endings from interruption and only emits ended for natural completion", async () => {
    const audios: Array<{ onended: (() => void) | null; onerror: (() => void) | null; play(): Promise<void>; pause(): void; removeAttribute(): void; load(): void }> = [];
    const oldAudio = globalThis.Audio, oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
    globalThis.Audio = function () {
      const audio = { onended: null, onerror: null, play: () => Promise.resolve(), pause() {}, removeAttribute() {}, load() {} };
      audios.push(audio);
      return audio;
    } as unknown as typeof Audio;
    URL.createObjectURL = () => "blob:fixture"; URL.revokeObjectURL = () => {};
    try {
      const out = new SharedAudioOutput(); let endings = 0;
      out.setEndedListener(() => { endings++; });
      const first = out.playMpegBase64("SUQz");
      audios[0].onended?.();
      assert.equal(await first, "ended"); assert.equal(endings, 1);
      const second = out.playMpegBase64("SUQz");
      const lateEnd = audios[1].onended;
      out.interrupt();
      assert.equal(await second, "interrupted");
      lateEnd?.(); assert.equal(endings, 1, "late end must not convert interruption to completion");
    } finally { globalThis.Audio = oldAudio; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; }
  });
});

describe("overlapping live and recorded audio state", () => {
  for (const first of ["pcm", "mpeg"] as const) it(`keeps the clock playing when ${first} ends before the other path`, async () => {
    const sources: Array<{ onended: (() => void) | null }> = [];
    const audios: Array<{ onended: (() => void) | null; onerror: (() => void) | null; play(): Promise<void>; pause(): void; removeAttribute(): void; load(): void }> = [];
    class TestContext {
      state = "running"; currentTime = 1; destination = {};
      createGain() { return { gain: { value: 1 }, connect() {} }; }
      createBuffer() { return { duration: 0.1, getChannelData: () => new Float32Array(1) }; }
      createBufferSource() { const source = { onended: null, playbackRate: { value: 1 }, connect() {}, disconnect() {}, start() {}, stop() {} }; sources.push(source); return source; }
    }
    const oldContext = globalThis.AudioContext, oldAudio = globalThis.Audio, oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
    globalThis.AudioContext = TestContext as unknown as typeof AudioContext;
    globalThis.Audio = function () { const audio = { onended: null, onerror: null, play: () => Promise.resolve(), pause() {}, removeAttribute() {}, load() {} }; audios.push(audio); return audio; } as unknown as typeof Audio;
    URL.createObjectURL = () => "blob:fixture"; URL.revokeObjectURL = () => {};
    try {
      const out = new SharedAudioOutput(), clocks: boolean[] = [];
      let ended = 0; out.setEndedListener(() => { ended++; }); out.onClock(clock => clocks.push(clock.playing));
      const pcm = out.playPcm16(new Uint8Array(2)), mpeg = out.playMpegBase64("SUQz");
      assert.equal(out.isPlaying, true);
      if (first === "pcm") { sources[0].onended?.(); await pcm; }
      else { audios[0].onended?.(); assert.equal(await mpeg, "ended"); }
      assert.equal(out.isPlaying, true); assert.equal(clocks.at(-1), true); assert.equal(ended, 0);
      if (first === "pcm") { audios[0].onended?.(); assert.equal(await mpeg, "ended"); }
      else { sources[0].onended?.(); await pcm; }
      assert.equal(out.isPlaying, false); assert.equal(clocks.at(-1), false); assert.equal(ended, 1);
    } finally { globalThis.AudioContext = oldContext; globalThis.Audio = oldAudio; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; }
  });
  it("stopping PCM does not claim a recorded reply has stopped", async () => {
    const oldAudio = globalThis.Audio, oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
    globalThis.Audio = class { play() { return Promise.resolve(); } pause() {} removeAttribute() {} load() {} } as unknown as typeof Audio;
    URL.createObjectURL = () => "blob:fixture"; URL.revokeObjectURL = () => {};
    try { const out = new SharedAudioOutput(); const recording = out.playMpegBase64("SUQz"); out.stop(); assert.equal(out.isPlaying, true); out.interrupt(); assert.equal(await recording, "interrupted"); assert.equal(out.isPlaying, false); }
    finally { globalThis.Audio = oldAudio; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; }
  });
});

describe("recorded audio cleanup recovery", () => {
  for (const failedStep of ["pause", "remove", "load"] as const) {
    it(`retains the player and settles as unconfirmed when ${failedStep} throws`, async () => {
      let failing = true, created = 0, revoked = 0;
      const calls: string[] = [];
      const audio = { onended: null, onerror: null, ontimeupdate: null, volume: 1, play: () => new Promise<void>(() => {}),
        pause() { calls.push("pause"); if (failing && failedStep === "pause") throw Error("pause"); },
        removeAttribute() { calls.push("remove"); if (failing && failedStep === "remove") throw Error("remove"); },
        load() { calls.push("load"); if (failing && failedStep === "load") throw Error("load"); } };
      const oldAudio = globalThis.Audio, oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
      globalThis.Audio = function () { created++; return audio; } as unknown as typeof Audio;
      URL.createObjectURL = () => "blob:retained"; URL.revokeObjectURL = () => { revoked++; };
      try {
        const out = new SharedAudioOutput();
        const pending = out.playMpegBase64("SUQz");
        const rejected = assert.rejects(pending, /shutdown could not be confirmed/);
        assert.equal(out.interrupt(), false);
        await rejected;
        assert.deepEqual(calls, ["pause", "remove", "load"]);
        assert.equal(out.recordedAudioShutdownUnconfirmed, true);
        assert.equal(out.isPlaying, true); assert.equal(audio.volume, 0); assert.equal(revoked, 0);
        out.setOutputVolume(1); assert.equal(audio.volume, 0);
        await assert.rejects(out.playMpegBase64("SUQz"), /Previous audio shutdown could not be confirmed/);
        assert.equal(created, 1);
        failing = false;
        assert.equal(out.stopHtmlAudio(), true);
        assert.equal(out.recordedAudioShutdownUnconfirmed, false);
        assert.equal(out.isPlaying, false); assert.equal(revoked, 1);
      } finally { globalThis.Audio = oldAudio; URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; }
    });
  }
});
