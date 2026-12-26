import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasAudioInputDevice, mapGetUserMediaError, probeMicrophone } from "./mic-probe.ts";

describe("voice-live mic-probe", () => {
  it("handles audioinput detection, empty/non-array lists, and enumerateDevices errors", async () => {
    assert.equal(
      await hasAudioInputDevice(async () => [{ kind: "audioinput" } as MediaDeviceInfo]),
      true,
    );
    assert.equal(
      await hasAudioInputDevice(async () => [{ kind: "videoinput" } as MediaDeviceInfo]),
      false,
    );
    assert.equal(
      await hasAudioInputDevice(async () => null as unknown as MediaDeviceInfo[]),
      false,
    );
    assert.equal(
      await hasAudioInputDevice(async () => {
        throw new Error("enumerate failed");
      }),
      false,
    );
  });

  it("maps DOMException, plain objects, and unknown errors without [object Object]", () => {
    for (const err of [
      { name: "NotAllowedError", message: "denied" },
      { name: "PermissionDeniedError", message: "" },
      { name: "SecurityError", message: "insecure context" },
      { message: "User permission denied" },
    ]) {
      const res = mapGetUserMediaError(err);
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.code, "denied");
    }

    for (const err of [
      { name: "NotFoundError", message: "" },
      { name: "DevicesNotFoundError", message: "" },
      { message: "Requested device not found" },
    ]) {
      const res = mapGetUserMediaError(err);
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.code, "not_found");
    }

    for (const err of [
      { name: "NotReadableError", message: "busy" },
      { name: "TrackStartError", message: "" },
      { name: "HardwareError", message: "" },
      { name: "AbortError", message: "" },
    ]) {
      const res = mapGetUserMediaError(err);
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.code, "not_readable");
    }

    const over = mapGetUserMediaError({ name: "OverconstrainedError", message: "bad rate" });
    assert.equal(over.ok, false);
    if (!over.ok) {
      assert.equal(over.code, "other");
      assert.match(over.error, /not supported/i);
    }

    const plain = mapGetUserMediaError({ message: "custom mic failure" });
    assert.equal(plain.ok, false);
    if (!plain.ok) {
      assert.equal(plain.code, "other");
      assert.equal(plain.error, "custom mic failure");
    }

    const empty = mapGetUserMediaError({});
    assert.equal(empty.ok, false);
    if (!empty.ok) {
      assert.equal(empty.code, "other");
      assert.equal(empty.error, "Microphone could not be opened.");
    }
  });

  it("stops all tracks even if an earlier track.stop() throws", async () => {
    let secondStopped = false;
    const res = await probeMicrophone({
      enumerateDevices: async () => [{ kind: "audioinput" } as MediaDeviceInfo],
      getUserMedia: async () =>
        ({
          getTracks: () => [
            {
              stop() {
                throw new Error("stop boom");
              },
            },
            {
              stop() {
                secondStopped = true;
              },
            },
          ],
        }) as unknown as MediaStream,
    });
    assert.equal(res.ok, true);
    assert.equal(secondStopped, true);
  });

  it("honors AbortSignal before start and stops late-resolving tracks when aborted mid-probe", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    let enumerateCalled = false;
    const early = await probeMicrophone({
      signal: preAborted.signal,
      enumerateDevices: async () => {
        enumerateCalled = true;
        return [{ kind: "audioinput" } as MediaDeviceInfo];
      },
      getUserMedia: async () => {
        throw new Error("should not call getUserMedia");
      },
    });
    assert.equal(early.ok, false);
    assert.equal(enumerateCalled, false);

    const midAbort = new AbortController();
    let resolveGum!: (stream: MediaStream) => void;
    let stoppedCount = 0;
    const pending = probeMicrophone({
      signal: midAbort.signal,
      enumerateDevices: async () => [{ kind: "audioinput" } as MediaDeviceInfo],
      getUserMedia: () =>
        new Promise<MediaStream>((resolve) => {
          resolveGum = resolve;
        }),
    });

    await new Promise((r) => setTimeout(r, 0));
    midAbort.abort();
    resolveGum({
      getTracks: () => [
        {
          stop() {
            stoppedCount += 1;
          },
        },
      ],
    } as unknown as MediaStream);

    const result = await pending;
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "other");
      assert.match(result.error, /canceled/i);
    }
    assert.equal(stoppedCount, 1);
  });

  it("returns no_device without invoking getUserMedia when no audioinput exists", async () => {
    let gumCalled = false;
    const res = await probeMicrophone({
      enumerateDevices: async () => [{ kind: "videoinput" } as MediaDeviceInfo],
      getUserMedia: async () => {
        gumCalled = true;
        return { getTracks: () => [] } as unknown as MediaStream;
      },
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, "no_device");
    assert.equal(gumCalled, false);
  });

  it("handles null-prototype, symbol, and throwing-getter error objects in mapGetUserMediaError without throwing", () => {
    const nullProto = Object.assign(Object.create(null), { name: Object.create(null), message: Object.create(null) });
    const res1 = mapGetUserMediaError(nullProto);
    assert.equal(res1.ok, false);
    if (!res1.ok) {
      assert.equal(res1.code, "other");
      assert.equal(res1.error, "Microphone could not be opened.");
    }

    const throwingObj = {
      get name() {
        throw new Error("boom name");
      },
      get message() {
        throw new Error("boom message");
      },
    };
    const res2 = mapGetUserMediaError(throwingObj);
    assert.equal(res2.ok, false);
    if (!res2.ok) {
      assert.equal(res2.code, "other");
      assert.equal(res2.error, "Microphone could not be opened.");
    }

    const symObj = { name: Symbol("denied"), message: Symbol("msg") };
    const res3 = mapGetUserMediaError(symObj);
    assert.equal(res3.ok, false);
  });

it("isolates hostile device getters, Error subclasses, AbortSignal getters, and stream.getTracks (Cycle 673)", async () => {
    const hostileDevice = {
      get kind() {
        throw new Error("device getter boom");
      },
    } as unknown as MediaDeviceInfo;
    const goodDevice = { kind: "audioinput" } as MediaDeviceInfo;
    assert.equal(await hasAudioInputDevice(async () => [hostileDevice, goodDevice]), true);
    assert.equal(await hasAudioInputDevice("not-a-fn" as unknown as () => Promise<MediaDeviceInfo[]>), false);

    class HostileError extends Error {
      override get name(): string {
        throw new Error("hostile name");
      }
      override get message(): string {
        throw new Error("hostile message");
      }
    }
    const mapped = mapGetUserMediaError(new HostileError());
    assert.equal(mapped.ok, false);
    if (!mapped.ok) {
      assert.equal(mapped.code, "other");
      assert.equal(mapped.error, "Microphone could not be opened.");
    }

    const hostileSignal = {
      get aborted(): boolean {
        throw new Error("signal boom");
      },
    } as unknown as AbortSignal;
    const hostileStream = {
      get getTracks() {
        throw new Error("getTracks getter boom");
      },
    } as unknown as MediaStream;
    const res = await probeMicrophone({
      signal: hostileSignal,
      enumerateDevices: async () => [goodDevice],
      getUserMedia: async () => hostileStream,
    });
    assert.deepEqual(res, { ok: true });
  });

  it("stops tracks returned as non-Array iterables and isolates hostile options getters (Cycle 691)", async () => {
    let stopped = 0;
    const track = {
      stop() {
        stopped += 1;
      },
    } as unknown as MediaStreamTrack;
    const iterableStream = {
      getTracks: () => new Set([track]),
    } as unknown as MediaStream;

    const okRes = await probeMicrophone({
      enumerateDevices: async () => [{ kind: "audioinput" } as MediaDeviceInfo],
      getUserMedia: async () => iterableStream,
    });
    assert.deepEqual(okRes, { ok: true });
    assert.equal(stopped, 1);

    const hostileOptions = {
      get signal(): AbortSignal {
        throw new Error("signal option boom");
      },
      get getUserMedia(): (constraints: MediaStreamConstraints) => Promise<MediaStream> {
        throw new Error("gum option boom");
      },
      get enumerateDevices(): () => Promise<MediaDeviceInfo[]> {
        throw new Error("enum option boom");
      },
    };
    const fallbackRes = await probeMicrophone(hostileOptions);
    assert.equal(fallbackRes.ok, false);
    if (!fallbackRes.ok) {
      assert.ok(["unavailable", "no_device"].includes(fallbackRes.code));
    }
  });

  it("single-reads flipping options/stream getters, bounds device/track scans, and freezes results (Cycle 708)", async () => {
    let gumReads = 0;
    let getTracksReads = 0;
    let stopped = 0;
    const manyTracks = Array.from({ length: 100 }, () => {
      let stopReads = 0;
      return {
        get stop() {
          stopReads += 1;
          if (stopReads > 1) throw new Error("stop read twice");
          return () => {
            stopped += 1;
          };
        },
      } as unknown as MediaStreamTrack;
    });
    const stream = {
      get getTracks() {
        getTracksReads += 1;
        if (getTracksReads > 1) throw new Error("getTracks read twice");
        return () => manyTracks;
      },
    } as unknown as MediaStream;

    const options = {
      enumerateDevices: async () => [
        ...Array.from({ length: 127 }, () => ({ kind: "videoinput" }) as MediaDeviceInfo),
        { kind: "audioinput" } as MediaDeviceInfo,
      ],
      get getUserMedia() {
        gumReads += 1;
        if (gumReads > 1) throw new Error("getUserMedia read twice");
        return async () => stream;
      },
    };

    const res = await probeMicrophone(options);
    assert.deepEqual(res, { ok: true });
    assert.equal(gumReads, 1);
    assert.equal(getTracksReads, 1);
    assert.equal(stopped, 64);
    assert.equal(Object.isFrozen(res), true);

    const hugeErr = mapGetUserMediaError({ name: "OtherError", message: "x".repeat(2000) });
    assert.equal(hugeErr.ok, false);
    if (!hugeErr.ok) {
      assert.equal(hugeErr.error.length, 512);
    }
    assert.equal(Object.isFrozen(hugeErr), true);
  });
  it("ignores Array options passed to probeMicrophone (Cycle 761)", async () => {
    const arrOpts = [] as unknown as Parameters<typeof probeMicrophone>[0];
    (arrOpts as unknown as Record<string, unknown>).getUserMedia = async () => {
      throw new Error("should not invoke array property");
    };
    const origNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      configurable: true,
      writable: true,
    });
    try {
      const res = await probeMicrophone(arrOpts);
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.code, "unavailable");
    } finally {
      if (origNav) Object.defineProperty(globalThis, "navigator", origNav);
      else delete (globalThis as Record<string, unknown>).navigator;
    }
  });
});
