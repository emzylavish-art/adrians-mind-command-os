import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequestSignal } from "./request-signal.ts";
import { transcribeWavBytes } from "./stt.ts";
import { mintRealtimeClientSecret as mintRealtime, transcribeWithXai } from "./realtime.ts";
import { mintRealtimeClientSecret as mintClientSecret } from "./client-secret.ts";
import { runOllamaConductor, probeOllamaConductor } from "./ollama-conductor.ts";
import { probeOllama } from "./ollama-probe.ts";

describe("createRequestSignal and caller AbortSignal hygiene across voice HTTP helpers", () => {
  it("createRequestSignal handles pre-abort, mid-flight abort, timeout, and cleanup listener removal", async () => {
    const pre = new AbortController();
    pre.abort("already-gone");
    const hPre = createRequestSignal(5_000, pre.signal);
    assert.equal(hPre.signal.aborted, true);
    hPre.cleanup();

    const mid = new AbortController();
    let removed = false;
    const origRemove = mid.signal.removeEventListener.bind(mid.signal);
    mid.signal.removeEventListener = ((...args: Parameters<AbortSignal["removeEventListener"]>) => {
      removed = true;
      return origRemove(...args);
    }) as AbortSignal["removeEventListener"];
    const hMid = createRequestSignal(5_000, mid.signal);
    assert.equal(hMid.signal.aborted, false);
    hMid.cleanup();
    assert.equal(removed, true, "cleanup() must detach caller abort listener");
    mid.abort("late");
    assert.equal(hMid.signal.aborted, false, "cleaned-up handle must not react to later caller aborts");

    const live = new AbortController();
    const hLive = createRequestSignal(5_000, live.signal);
    live.abort("barge-in");
    assert.equal(hLive.signal.aborted, true);
    hLive.cleanup();

    const hTimeout = createRequestSignal(15);
    assert.equal(hTimeout.signal.aborted, false);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(hTimeout.signal.aborted, true);
    hTimeout.cleanup();
  });

  it("transcribeWavBytes honors pre-abort, mid-body abort, and sanitizes non-finite HTTP status", async () => {
    const pre = new AbortController();
    pre.abort();
    let called = 0;
    const rPre = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2, 3]),
      apiKey: "test-key",
      signal: pre.signal,
      fetchImpl: (async () => {
        called += 1;
        throw new Error("should not be called");
      }) as typeof fetch,
    });
    assert.equal(rPre.ok, false);
    assert.equal(called, 0);
    if (!rPre.ok) assert.match(rPre.error, /canceled/i);

    const mid = new AbortController();
    let bodyCanceled = false;
    const rMid = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2, 3]),
      apiKey: "test-key",
      signal: mid.signal,
      fetchImpl: (async (_url, init) => {
        assert.equal(init?.signal?.aborted, false);
        return {
          ok: true,
          status: 200,
          body: {
            cancel: async () => {
              bodyCanceled = true;
            },
          },
          json: async () => {
            mid.abort();
            return { text: "stale transcript" };
          },
        } as unknown as Response;
      }) as typeof fetch,
    });
    assert.equal(rMid.ok, false);
    if (!rMid.ok) assert.match(rMid.error, /canceled/i);
    assert.equal(bodyCanceled, false);

    const rBadStatus = await transcribeWavBytes({
      bytes: new Uint8Array([1, 2, 3]),
      apiKey: "test-key",
      fetchImpl: (async () =>
        ({
          ok: false,
          status: Number.NaN,
          body: { cancel: async () => {} },
        }) as unknown as Response) as typeof fetch,
    });
    assert.equal(rBadStatus.ok, false);
    if (!rBadStatus.ok) assert.match(rBadStatus.error, /unexpected status/i);
  });

  it("realtime.ts and client-secret.ts honor pre-abort and mid-flight/post-headers abort", async () => {
    const pre = new AbortController();
    pre.abort();
    let calls = 0;
    const neverFetch = (async () => {
      calls += 1;
      throw new Error("should not run");
    }) as typeof fetch;

    const r1 = await mintRealtime({ apiKey: "k", fetch: neverFetch, signal: pre.signal });
    const r2 = await transcribeWithXai({
      apiKey: "k",
      fetch: neverFetch,
      bytes: new Uint8Array([1, 2]).buffer,
      signal: pre.signal,
    });
    const r3 = await mintClientSecret({
      env: { XAI_VOICE_API_KEY: "k" },
      fetchImpl: neverFetch,
      signal: pre.signal,
    });
    assert.equal(calls, 0);
    assert.equal(r1.ok, false);
    assert.equal(r2.ok, false);
    assert.equal(r3.ok, false);

    const ac = new AbortController();
    let canceledBody = false;
    const rPostHeader = await mintClientSecret({
      env: { XAI_VOICE_API_KEY: "k" },
      signal: ac.signal,
      fetchImpl: (async () => {
        ac.abort();
        return {
          ok: true,
          status: 200,
          body: {
            cancel: async () => {
              canceledBody = true;
            },
          },
          json: async () => ({ value: "secret-should-not-leak", expires_at: 9999999999 }),
        } as unknown as Response;
      }) as typeof fetch,
    });
    assert.equal(rPostHeader.ok, false);
    if (!rPostHeader.ok) assert.match(rPostHeader.error, /canceled/i);
    assert.equal(canceledBody, true, "response.body must be canceled when aborted right after headers");
  });

  it("ollama-conductor and ollama-probe classify caller aborts as canceled with unreachable=false", async () => {
    const pre = new AbortController();
    pre.abort();
    let calls = 0;
    const neverFetch = (async () => {
      calls += 1;
      throw new Error("should not run");
    }) as typeof fetch;

    const cPre = await runOllamaConductor("hello", { fetchImpl: neverFetch, signal: pre.signal });
    assert.equal(cPre.ok, false);
    if (!cPre.ok) {
      assert.equal(cPre.unreachable, false);
      assert.match(cPre.error, /canceled/i);
    }

    const pPre = await probeOllamaConductor({ fetchImpl: neverFetch, signal: pre.signal });
    assert.equal(pPre.ok, false);
    if (!pPre.ok) assert.equal(pPre.unreachable, false);

    const opPre = await probeOllama({ fetchImpl: neverFetch, signal: pre.signal });
    assert.equal(opPre.ok, false);
    if (!opPre.ok) assert.equal(opPre.hint, "Canceled");
    assert.equal(calls, 0);

    const mid = new AbortController();
    const cMid = await runOllamaConductor("hello", {
      signal: mid.signal,
      fetchImpl: (async (_url, init) => {
        assert.ok(init?.signal);
        mid.abort("barge-in");
        assert.equal(init!.signal!.aborted, true, "combined signal must abort immediately on caller abort");
        throw new Error("aborted");
      }) as typeof fetch,
    });
    assert.equal(cMid.ok, false);
    if (!cMid.ok) {
      assert.equal(cMid.unreachable, false, "barge-in abort must not mark Ollama as unreachable");
      assert.match(cMid.error, /canceled/i);
    }
  });

  it("createRequestSignal clamps non-finite/overflowing timeoutMs and survives malformed callerSignal", async () => {
    const hInf = createRequestSignal(Number.POSITIVE_INFINITY);
    const hNaN = createRequestSignal(Number.NaN);
    const hHuge = createRequestSignal(Number.MAX_SAFE_INTEGER);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(hInf.signal.aborted, false, "Infinity must not overflow setTimeout to 1ms");
    assert.equal(hNaN.signal.aborted, false, "NaN must not coerce to 0ms");
    assert.equal(hHuge.signal.aborted, false, "MAX_SAFE_INTEGER must clamp below 32-bit timer overflow");
    hInf.cleanup();
    hNaN.cleanup();
    hHuge.cleanup();

    const fakeSignal = {
      aborted: false,
      addEventListener: () => {
        throw new Error("listener boom");
      },
      removeEventListener: () => {
        throw new Error("remove boom");
      },
    } as unknown as AbortSignal;
    const hFake = createRequestSignal(5_000, fakeSignal);
    assert.equal(hFake.signal.aborted, false);
    hFake.cleanup();
  });

  it("guards single-read hostile/flipping callerSignal getters, post-register abort race, and freezes handle (cycle 702)", () => {
    // Throwing aborted/reason getters must not throw from createRequestSignal
    const hostileAborted = {
      get aborted(): boolean {
        throw new Error("aborted boom");
      },
      get reason(): unknown {
        throw new Error("reason boom");
      },
    } as unknown as AbortSignal;
    const hHostile = createRequestSignal(5_000, hostileAborted);
    assert.equal(Object.isFrozen(hHostile), true);
    assert.equal(hHostile.signal.aborted, false);
    hHostile.cleanup();

    // Flipping addEventListener/removeEventListener getters must be read once each
    let addReads = 0;
    let removeReads = 0;
    const flippingSignal = {
      aborted: false,
      get addEventListener() {
        addReads += 1;
        if (addReads === 1) return () => {};
        throw new Error("second addEventListener read");
      },
      get removeEventListener() {
        removeReads += 1;
        if (removeReads === 1) return () => {};
        throw new Error("second removeEventListener read");
      },
    } as unknown as AbortSignal;
    const hFlip = createRequestSignal(5_000, flippingSignal);
    assert.equal(addReads, 1);
    hFlip.cleanup();
    assert.equal(removeReads, 1);

    // Abort racing during addEventListener registration must still abort the combined signal
    let abortedFlag = false;
    const racingSignal = {
      get aborted(): boolean {
        return abortedFlag;
      },
      reason: "raced-abort",
      addEventListener() {
        abortedFlag = true;
      },
      removeEventListener() {},
    } as unknown as AbortSignal;
    const hRace = createRequestSignal(5_000, racingSignal);
    assert.equal(hRace.signal.aborted, true);
    hRace.cleanup();
  });
  it("detaches callerSignal abort listener immediately when timeout fires (cycle 753)", async () => {
    let added = 0;
    let removed = 0;
    const fakeSignal = {
      aborted: false,
      addEventListener: () => {
        added += 1;
      },
      removeEventListener: () => {
        removed += 1;
      },
    } as unknown as AbortSignal;
    const handle = createRequestSignal(10, fakeSignal);
    assert.equal(added, 1);
    assert.equal(removed, 0);
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(handle.signal.aborted, true);
    assert.equal(removed, 1, "timeout must detach callerSignal listener immediately without waiting for cleanup()");
    handle.cleanup();
    assert.equal(removed, 1, "subsequent cleanup() must be idempotent");
  });

  it("requires strict boolean aborted === true on callerSignal (cycle 759)", () => {
    const fakeSignal = {
      aborted: "no",
      addEventListener() {},
      removeEventListener() {},
    } as unknown as AbortSignal;
    const req = createRequestSignal(5_000, fakeSignal);
    try {
      assert.equal(req.signal.aborted, false);
    } finally {
      req.cleanup();
    }
  });
});
