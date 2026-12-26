import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasAudioInputDevice, mapGetUserMediaError, MAX_MIC_ERROR_MESSAGE_CHARS, probeMicrophone } from "./mic-probe.ts";

describe("mic probe", () => {
  it("reports no device when enumerateDevices has no audioinput or returns malformed values", async () => {
    assert.equal(await hasAudioInputDevice(async () => [{ kind: "videoinput" } as MediaDeviceInfo]), false);
    assert.equal(await hasAudioInputDevice(async () => null as unknown as MediaDeviceInfo[]), false);
    assert.equal(await hasAudioInputDevice(async () => [null as unknown as MediaDeviceInfo]), false);
    const probe = await probeMicrophone({
      enumerateDevices: async () => [],
      getUserMedia: async () => {
        throw new Error("should not call getUserMedia");
      },
    });
    assert.equal(probe.ok, false);
    if (!probe.ok) {
      assert.equal(probe.code, "no_device");
      assert.match(probe.error, /No microphone found/);
    }
  });

  it("maps NotAllowedError / NotFoundError / NotReadableError and plain DOMException-like objects", () => {
    const denied = mapGetUserMediaError({ name: "NotAllowedError", message: "denied" });
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.code, "denied");
      assert.match(denied.error, /permission was denied/i);
    }
    const permDenied = mapGetUserMediaError({ name: "PermissionDeniedError", message: "" });
    assert.equal(permDenied.ok, false);
    if (!permDenied.ok) assert.equal(permDenied.code, "denied");

    const missing = mapGetUserMediaError({ name: "DevicesNotFoundError", message: "" });
    assert.equal(missing.ok, false);
    if (!missing.ok) {
      assert.equal(missing.code, "not_found");
      assert.match(missing.error, /No microphone found/i);
    }
    const busy = mapGetUserMediaError({ name: "TrackStartError", message: "" });
    assert.equal(busy.ok, false);
    if (!busy.ok) {
      assert.equal(busy.code, "not_readable");
      assert.match(busy.error, /busy or unreadable/i);
    }
    const plain = mapGetUserMediaError({ name: "OverconstrainedError", message: "bad\x07 rate" });
    assert.equal(plain.ok, false);
    if (!plain.ok) {
      assert.equal(plain.code, "other");
      assert.equal(plain.error, "bad rate");
    }
    const emptyObj = mapGetUserMediaError({});
    assert.equal(emptyObj.ok, false);
    if (!emptyObj.ok) assert.equal(emptyObj.error, "Microphone could not be opened.");
  });

  it("returns ok when a device exists, stops all tracks even if one throws, and respects AbortSignal", async () => {
    let stoppedSecond = false;
    const probe = await probeMicrophone({
      enumerateDevices: async () => [
        { kind: "audioinput", deviceId: "1", label: "mic", groupId: "", toJSON() { return {}; } } as MediaDeviceInfo,
      ],
      getUserMedia: async () =>
        ({
          getTracks: () => [
            { stop() { throw new Error("stop failed"); } },
            { stop() { stoppedSecond = true; } },
          ],
        }) as unknown as MediaStream,
    });
    assert.equal(probe.ok, true);
    assert.equal(stoppedSecond, true);

    const ac = new AbortController();
    ac.abort();
    const aborted = await probeMicrophone({
      signal: ac.signal,
      enumerateDevices: async () => {
        throw new Error("should not enumerate when aborted");
      },
      getUserMedia: async () => {
        throw new Error("should not call getUserMedia when aborted");
      },
    });
    assert.equal(aborted.ok, false);
    if (!aborted.ok) assert.match(aborted.error, /cancelled/i);

    // Mid-flight abort during hanging getUserMedia resolves immediately and stops late stream
    const acMid = new AbortController();
    let resolveLate!: (s: MediaStream) => void;
    let lateStopped = false;
    const midPromise = probeMicrophone({
      signal: acMid.signal,
      enumerateDevices: async () => [{ kind: "audioinput" } as MediaDeviceInfo],
      getUserMedia: () =>
        new Promise<MediaStream>((resolve) => {
          resolveLate = resolve;
        }),
    });
    await new Promise((r) => setTimeout(r, 10));
    acMid.abort();
    const midResult = await midPromise;
    assert.equal(midResult.ok, false);
    if (!midResult.ok) assert.match(midResult.error, /cancelled/i);
    resolveLate({
      getTracks: () => [{ stop() { lateStopped = true; } }],
    } as unknown as MediaStream);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(lateStopped, true);
  });

  it("guards hostile error/device getters, malformed signals, and nullish streams (Cycle 670)", async () => {
    const hostileErr = {
      get name(): string {
        throw new Error("boom");
      },
      get message(): string {
        throw new Error("boom");
      },
    };
    const mapped = mapGetUserMediaError(hostileErr);
    assert.equal(mapped.ok, false);
    if (!mapped.ok) {
      assert.equal(mapped.code, "other");
      assert.equal(mapped.error, "Microphone could not be opened.");
    }

    const hostileDev = {
      get kind(): string {
        throw new Error("boom");
      },
    } as unknown as MediaDeviceInfo;
    assert.equal(
      await hasAudioInputDevice(async () => [hostileDev, { kind: "audioinput" } as MediaDeviceInfo]),
      true,
    );

    const nullStream = await probeMicrophone({
      enumerateDevices: async () => [{ kind: "audioinput" } as MediaDeviceInfo],
      getUserMedia: async () => null as unknown as MediaStream,
      signal: { aborted: false } as unknown as AbortSignal,
    });
    assert.equal(nullStream.ok, false);
    if (!nullStream.ok) {
      assert.equal(nullStream.code, "other");
      assert.match(nullStream.error, /no audio stream/i);
    }
  });
  it("isolates hostile/flipping getters, bounds device/track scans, and freezes results (cycle 703)", async () => {
    let getTracksReads = 0;
    let stopReads = 0;
    let stopped = 0;
    const track = {} as MediaStreamTrack;
    Object.defineProperty(track, "stop", {
      get() {
        stopReads += 1;
        return stopReads === 1 ? () => { stopped += 1; } : () => { throw new Error("second read"); };
      },
    });
    const stream = {} as MediaStream;
    Object.defineProperty(stream, "getTracks", {
      get() {
        getTracksReads += 1;
        return getTracksReads === 1 ? () => [track] : () => { throw new Error("second read"); };
      },
    });

    const okRes = await probeMicrophone({
      enumerateDevices: async () => [{ kind: "audioinput" } as MediaDeviceInfo],
      getUserMedia: async () => stream,
    });
    assert.equal(okRes.ok, true);
    assert.equal(Object.isFrozen(okRes), true);
    assert.equal(getTracksReads, 1);
    assert.equal(stopReads, 1);
    assert.equal(stopped, 1);

    // Bounded device scan: audioinput beyond 256 cap is ignored.
    const manySpeakers = Array.from({ length: 300 }, () => ({ kind: "audiooutput" } as MediaDeviceInfo));
    manySpeakers.push({ kind: "audioinput" } as MediaDeviceInfo);
    assert.equal(await hasAudioInputDevice(async () => manySpeakers), false);

    // Hostile getter on options fails closed without throwing.
    const hostileOpts = {} as Parameters<typeof probeMicrophone>[0];
    Object.defineProperty(hostileOpts, "signal", {
      get() { throw new Error("boom"); },
    });
    const errRes = await probeMicrophone(hostileOpts);
    assert.equal(errRes.ok, false);
    assert.equal(Object.isFrozen(errRes), true);
    assert.equal(Object.isFrozen(mapGetUserMediaError(new Error("boom"))), true);
  });
  it("bounds oversized error strings, guards hostile/sparse device & track slots, and stops late streams on flipping abort signals (cycle 754)", async () => {
    // Oversized unknown error message is bounded without splitting surrogate pairs
    const emojiPair = "\u{1F3A4}";
    const hugeMsg = "bad\u202E " + "a".repeat(295) + emojiPair + "z".repeat(20_000);
    const mapped = mapGetUserMediaError({ name: "X".repeat(5_000), message: hugeMsg });
    assert.equal(mapped.ok, false);
    if (!mapped.ok) {
      assert.equal(mapped.code, "other");
      assert.equal(mapped.error.length <= MAX_MIC_ERROR_MESSAGE_CHARS, true);
      assert.equal(mapped.error.includes("\u202E"), false);
      const lastCode = mapped.error.charCodeAt(mapped.error.length - 1);
      assert.equal(lastCode >= 0xd800 && lastCode <= 0xdbff, false);
    }

    // Hostile array slot getter and sparse hole in enumerateDevices do not abort scanning
    const hostileDevices = new Array<MediaDeviceInfo>(3);
    Object.defineProperty(hostileDevices, 0, {
      get() { throw new Error("slot 0 boom"); },
      enumerable: true,
    });
    // slot 1 is a sparse hole
    hostileDevices[2] = { kind: "audioinput" } as MediaDeviceInfo;
    assert.equal(await hasAudioInputDevice(async () => hostileDevices), true);

    // Hostile array slot getter and sparse hole in getTracks do not prevent stopping later tracks
    let stoppedTrack2 = false;
    const hostileTracks = new Array<MediaStreamTrack>(3);
    Object.defineProperty(hostileTracks, 0, {
      get() { throw new Error("track 0 boom"); },
      enumerable: true,
    });
    // slot 1 is a sparse hole
    hostileTracks[2] = { stop() { stoppedTrack2 = true; } } as unknown as MediaStreamTrack;
    const res = await probeMicrophone({
      enumerateDevices: async () => [{ kind: "audioinput" } as MediaDeviceInfo],
      getUserMedia: async () => ({ getTracks: () => hostileTracks }) as unknown as MediaStream,
    });
    assert.equal(res.ok, true);
    assert.equal(stoppedTrack2, true);

    // Flipping signal.aborted back to false after abort still stops a late-resolving stream
    let abortedFlag = false;
    let onAbortCb: (() => void) | null = null;
    const flippingSignal = {
      get aborted() { return abortedFlag; },
      addEventListener(_type: string, cb: () => void) { onAbortCb = cb; },
      removeEventListener() { onAbortCb = null; },
    } as unknown as AbortSignal;
    let resolveLate!: (s: MediaStream) => void;
    let lateStopped = false;
    const p = probeMicrophone({
      signal: flippingSignal,
      enumerateDevices: async () => [{ kind: "audioinput" } as MediaDeviceInfo],
      getUserMedia: () => new Promise<MediaStream>((resolve) => { resolveLate = resolve; }),
    });
    await new Promise((r) => setTimeout(r, 10));
    abortedFlag = true;
    onAbortCb?.();
    const cancelled = await p;
    assert.equal(cancelled.ok, false);
    // Flip aborted back to false before late stream resolves
    abortedFlag = false;
    resolveLate({ getTracks: () => [{ stop() { lateStopped = true; } }] } as unknown as MediaStream);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(lateStopped, true);
  });
});
