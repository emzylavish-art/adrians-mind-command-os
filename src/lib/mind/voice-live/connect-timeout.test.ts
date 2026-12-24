import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConnectTimeoutError, isAbortError, withTimeout } from "./connect-timeout.ts";

describe("connect-timeout", () => {
  it("times out a hung promise into ConnectTimeoutError", async () => {
    const hung = new Promise<void>(() => {});
    await assert.rejects(
      () => withTimeout(hung, 30, "mic", "Microphone did not respond in time."),
      (err: unknown) => err instanceof ConnectTimeoutError && err.phase === "mic",
    );
  });

  it("aborts early when AbortSignal fires", async () => {
    const hung = new Promise<void>(() => {});
    const ac = new AbortController();
    const p = withTimeout(hung, 5_000, "mint", "mint hung", ac.signal);
    queueMicrotask(() => ac.abort());
    await assert.rejects(p, (err: unknown) => isAbortError(err));
  });

  it("resolves when the inner promise wins", async () => {
    const value = await withTimeout(Promise.resolve(7), 100, "ws", "ws hung");
    assert.equal(value, 7);
  });

  it("handles pre-aborted signals, Infinity timeout, and non-positive/NaN timeouts cleanly", async () => {
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () => withTimeout(new Promise<void>(() => {}), 5_000, "mic", "mic hung", ac.signal),
      (err: unknown) => isAbortError(err),
    );

    const infVal = await withTimeout(
      new Promise<number>((r) => setTimeout(() => r(42), 15)),
      Number.POSITIVE_INFINITY,
      "ws",
      "ws hung",
    );
    assert.equal(infVal, 42);

    await assert.rejects(
      () => withTimeout(new Promise<void>(() => {}), Number.NaN, "mint", "mint bad timeout"),
      (err: unknown) => err instanceof ConnectTimeoutError && err.phase === "mint",
    );

    await assert.rejects(
      () => withTimeout(Promise.reject(new Error("boom")), 5_000, "mic-start", "mic-start hung"),
      (err: unknown) => err instanceof Error && err.message === "boom",
    );
  });

  it("clamps >32-bit timeout delays instead of overflowing to 1 ms and suppresses pre-aborted rejections", async () => {
    // Delays > 2_147_483_647 ms would overflow setTimeout to 1 ms without clamping.
    const val = await withTimeout(
      new Promise<number>((r) => setTimeout(() => r(99), 20)),
      3_000_000_000,
      "ws",
      "ws hung",
    );
    assert.equal(val, 99);

    // Pre-aborted signal with a rejecting promise must not trigger unhandledRejection.
    const ac = new AbortController();
    ac.abort();
    const lateReject = new Promise<void>((_, rej) => setTimeout(() => rej(new Error("late")), 5));
    await assert.rejects(
      () => withTimeout(lateReject, 5_000, "mint", "mint hung", ac.signal),
      (err: unknown) => isAbortError(err),
    );
    await new Promise((r) => setTimeout(r, 15));
  });
});
