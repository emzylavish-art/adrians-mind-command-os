import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLivePlayback, MAX_PLAYBACK_DELTA_BASE64_CHARS } from "./playback.ts";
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

  it("sanitizes invalid sampleRate, coerces isPlaying to boolean, and ignores malformed localStorage (cycle 674)", async () => {
    const receivedRates: Array<number | undefined> = [];
    const fakeSpeaker = {
      isPlaying: 1 as unknown as boolean,
      async playPcm16Base64(_b64: string, sampleRate?: number) {
        receivedRates.push(sampleRate);
      },
      interrupt() {},
      dispose() {},
    } as unknown as LiveSpeakerGain;

    const pb = createLivePlayback(fakeSpeaker);
    assert.strictEqual(pb.isPlaying, true);

    await pb.playDeltaBase64("AAAA", Number.NaN);
    await pb.playDeltaBase64("BBBB", -16000);
    await pb.playDeltaBase64("CCCC", Number.POSITIVE_INFINITY);
    await pb.playDeltaBase64("DDDD", "16000" as unknown as number);
    await pb.playDeltaBase64("EEEE", 24000);
    assert.deepEqual(receivedRates, [undefined, undefined, undefined, undefined, 24000]);

    const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: "not-a-function" },
    });
    try {
      const pb2 = createLivePlayback();
      assert.strictEqual(pb2.isPlaying, false);
      pb2.dispose?.();
    } finally {
      if (desc) {
        Object.defineProperty(globalThis, "localStorage", desc);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  });

  it("blocks post-dispose playDeltaBase64 resurrection, makes dispose idempotent, and guards hostile isPlaying (cycle 690)", async () => {
    const calls: string[] = [];
    let throwOnIsPlaying = false;
    const fakeSpeaker = {
      get isPlaying() {
        if (throwOnIsPlaying) throw new Error("hostile getter");
        return true;
      },
      async playPcm16Base64(b64: string) {
        calls.push(`play:${b64}`);
      },
      interrupt() {
        calls.push("interrupt");
      },
      dispose() {
        calls.push("dispose");
      },
    } as unknown as LiveSpeakerGain;

    const pb = createLivePlayback(fakeSpeaker);
    throwOnIsPlaying = true;
    assert.strictEqual(pb.isPlaying, false);
    throwOnIsPlaying = false;
    assert.strictEqual(pb.isPlaying, true);

    pb.dispose?.();
    pb.dispose?.(); // idempotent
    assert.strictEqual(pb.isPlaying, false);
    await pb.playDeltaBase64("AAAA", 16000);
    pb.interrupt();
    pb.reset();
    assert.deepEqual(calls, ["dispose"]);
  });

  it("single-reads flipping localStorage, freezes LivePlayback handle, and isolates throwing speaker teardown (cycle 707)", () => {
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    let lsReads = 0;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        lsReads++;
        if (lsReads === 1) {
          return {
            getItem() {
              return "0.5";
            },
          };
        }
        throw new Error("flipping localStorage");
      },
    });
    try {
      const pbAuto = createLivePlayback();
      assert.equal(lsReads, 1);
      assert.equal(Object.isFrozen(pbAuto), true);
      assert.equal(pbAuto.speaker.volumeLevel, 0.5);
      pbAuto.dispose?.();
    } finally {
      if (origDesc) Object.defineProperty(globalThis, "localStorage", origDesc);
      else delete (globalThis as Record<string, unknown>).localStorage;
    }

    let playing = true;
    const hostileSpeaker = {
      get isPlaying() {
        return playing;
      },
      interrupt() {
        throw new Error("interrupt boom");
      },
      dispose() {
        throw new Error("dispose boom");
      },
    } as unknown as LiveSpeakerGain;
    const pb = createLivePlayback(hostileSpeaker);
    assert.equal(Object.isFrozen(pb), true);
    assert.equal(pb.isPlaying, true);
    playing = false;
    assert.equal(pb.isPlaying, false);
    assert.doesNotThrow(() => pb.interrupt());
    assert.doesNotThrow(() => pb.reset());
    assert.doesNotThrow(() => pb.dispose?.());
  });

  it("drops oversized base64 deltas and isolates throwing/rejecting speaker.playPcm16Base64 (cycle 746)", async () => {
    let calls = 0;
    const fakeSpeaker = {
      isPlaying: false,
      playPcm16Base64() {
        calls += 1;
        if (calls === 1) throw new Error("sync play boom");
        return Promise.reject(new Error("async play boom"));
      },
      interrupt() {},
      dispose() {},
    } as unknown as LiveSpeakerGain;

    const pb = createLivePlayback(fakeSpeaker);
    await pb.playDeltaBase64("A".repeat(MAX_PLAYBACK_DELTA_BASE64_CHARS + 1), 16000);
    assert.equal(calls, 0, "oversized base64 delta must be dropped before reaching speaker");

    await assert.doesNotReject(() => pb.playDeltaBase64("AAAA", 16000));
    await assert.doesNotReject(() => pb.playDeltaBase64("BBBB", 16000));
    assert.equal(calls, 2);
    pb.dispose?.();
  });

  it("rejects array-as-speaker and array-as-localStorage cleanly (cycle 764)", () => {
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const arrStorage = Object.assign([], { getItem: () => "0.25" });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: arrStorage,
    });
    try {
      const pbFromArrSpeaker = createLivePlayback([] as unknown as LiveSpeakerGain);
      assert.equal(Array.isArray(pbFromArrSpeaker.speaker), false);
      assert.equal(pbFromArrSpeaker.speaker.volumeLevel, 1);
      pbFromArrSpeaker.dispose?.();
    } finally {
      if (origDesc) Object.defineProperty(globalThis, "localStorage", origDesc);
      else delete (globalThis as Record<string, unknown>).localStorage;
    }
  });
});
