import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {ConnectTimeoutError, isAbortError, withTimeout, MAX_TIMEOUT_MESSAGE_CHARS } from "./connect-timeout.ts";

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

  it("hardens withTimeout and isAbortError against hostile AbortSignal/Error getters and non-thenable inputs (Cycle 672)", async () => {
    const hostileSignal = Object.defineProperties(
      {},
      {
        aborted: {
          get() {
            throw new Error("aborted getter threw");
          },
        },
        addEventListener: {
          value() {
            throw new Error("addEventListener threw");
          },
        },
        removeEventListener: {
          value() {
            throw new Error("removeEventListener threw");
          },
        },
      },
    ) as unknown as AbortSignal;

    const val = await withTimeout(Promise.resolve(123), 500, "ws", "ws hung", hostileSignal);
    assert.equal(val, 123);

    // Non-thenable input still resolves cleanly instead of throwing synchronously
    const plain = await withTimeout("ok" as unknown as Promise<string>, 500, "mint", "mint hung");
    assert.equal(plain, "ok");

    // Hostile Error-like object with throwing name getter returns false instead of throwing
    const hostileErr = Object.defineProperty({}, "name", {
      get() {
        throw new Error("hostile name getter");
      },
    });
    assert.equal(isAbortError(hostileErr), false);
  });

  it("closes TOCTOU abort race during addEventListener and guards hostile timeout messages (Cycle 692)", async () => {
    let aborted = false;
    const racingSignal = {
      get aborted() {
        return aborted;
      },
      addEventListener() {
        // Simulates signal aborting right as listener registration runs without firing callback
        aborted = true;
      },
      removeEventListener() {},
    } as unknown as AbortSignal;

    await assert.rejects(
      () => withTimeout(new Promise<void>(() => {}), 5_000, "ws", "ws hung", racingSignal),
      (err: unknown) => isAbortError(err),
    );

    const hostileMsg = {
      toString() {
        throw new Error("toString threw");
      },
    } as unknown as string;

    await assert.rejects(
      () => withTimeout(new Promise<void>(() => {}), 10, "mint", hostileMsg),
      (err: unknown) =>
        err instanceof ConnectTimeoutError &&
        err.phase === "mint" &&
        err.message === "Connect timed out.",
    );

    const hostileThenable = {
      get then() {
        throw new Error("then getter threw");
      },
    } as unknown as Promise<void>;

    await assert.rejects(
      () => withTimeout(hostileThenable, 5_000, "mic", "mic hung"),
      (err: unknown) => err instanceof Error && err.message === "then getter threw",
    );
  });

  it("single-reads flipping Error.name and AbortSignal listener getters with receiver binding (Cycle 706)", async () => {
    let nameReads = 0;
    const flippingErr = new Error("boom");
    Object.defineProperty(flippingErr, "name", {
      get() {
        nameReads += 1;
        return nameReads === 1 ? "Error" : "AbortError";
      },
    });
    assert.equal(isAbortError(flippingErr), false);
    assert.equal(nameReads, 1);

    let addReads = 0;
    let removeReads = 0;
    let addThis: unknown = null;
    let removeThis: unknown = null;
    const flippingSignal = {
      aborted: false,
      get addEventListener() {
        addReads += 1;
        if (addReads === 1) {
          return function (this: unknown) {
            addThis = this;
          };
        }
        throw new Error("second addEventListener read");
      },
      get removeEventListener() {
        removeReads += 1;
        if (removeReads === 1) {
          return function (this: unknown) {
            removeThis = this;
          };
        }
        throw new Error("second removeEventListener read");
      },
    } as unknown as AbortSignal;

    const out = await withTimeout(Promise.resolve("ok"), 500, "ws", "ws hung", flippingSignal);
    assert.equal(out, "ok");
    assert.equal(addReads, 1);
    assert.equal(removeReads, 1);
    assert.equal(addThis, flippingSignal);
    assert.equal(removeThis, flippingSignal);
  });

  it("bounds oversized ConnectTimeoutError messages from strings and objects (Cycle 760)", () => {
    const huge = "m".repeat(MAX_TIMEOUT_MESSAGE_CHARS + 128);
    const err1 = new ConnectTimeoutError("ws", huge);
    assert.equal(err1.message.length, MAX_TIMEOUT_MESSAGE_CHARS);
    const err2 = new ConnectTimeoutError("mint", { toString: () => huge } as unknown as string);
    assert.equal(err2.message.length, MAX_TIMEOUT_MESSAGE_CHARS);
  });
});
