import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CappedBodyAbortError,
  bindResponseSignal,
  classifyBodyReadAbort,
  fetchWithBoundSignal,
  isTimeoutAbortError,
  readCappedBody,
  readCappedBytes,
} from "./http-body.ts";

test("text-only response fallback counts UTF-8 bytes without depending on Node Buffer", async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "Buffer");
  Object.defineProperty(globalThis, "Buffer", { configurable: true, value: undefined });
  try {
    const response = {
      headers: { get: () => null },
      body: undefined,
      text: async () => "éé",
    };
    assert.deepEqual(await readCappedBody(response, 3), { ok: false });
    assert.deepEqual(await readCappedBody(response, 4), { ok: true, text: "éé" });
  } finally {
    if (prior) Object.defineProperty(globalThis, "Buffer", prior);
    else Reflect.deleteProperty(globalThis, "Buffer");
  }
});

test("readCappedBody cancels a stalled ReadableStream and throws TimeoutError when timeoutMs expires", async () => {
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("partial-"));
    },
    cancel() {
      canceled = true;
    },
  });
  const response = new Response(stream);
  await assert.rejects(
    () => readCappedBody(response, 1024, { timeoutMs: 25 }),
    (err: unknown) => {
      assert.ok(err instanceof CappedBodyAbortError);
      assert.equal(err.name, "TimeoutError");
      assert.equal(err.reason, "timeout");
      assert.equal(isTimeoutAbortError(err), true);
      assert.equal(classifyBodyReadAbort(err), "timeout");
      return true;
    },
  );
  assert.equal(canceled, true);
});

test("readCappedBody propagates caller AbortSignal, cancels stalled stream, and classifies as caller_abort", async () => {
  let canceled = false;
  const controller = new AbortController();
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      return new Promise(() => {});
    },
    cancel() {
      canceled = true;
    },
  });
  const response = new Response(stream);
  setTimeout(() => controller.abort(new Error("user stopped")), 20);
  await assert.rejects(
    () => readCappedBody(response, 1024, { signal: controller.signal }),
    (err: unknown) => {
      assert.ok(err instanceof CappedBodyAbortError);
      assert.equal(err.name, "AbortError");
      assert.equal(err.reason, "abort");
      assert.equal(isTimeoutAbortError(err, controller.signal), false);
      assert.equal(classifyBodyReadAbort(err, { requestSignal: controller.signal, callerSignal: controller.signal }), "caller_abort");
      return true;
    },
  );
  assert.equal(canceled, true);
});

test("bindResponseSignal and fetchWithBoundSignal automatically propagate AbortSignal into readCappedBody and readCappedBytes", async () => {
  let textCanceled = false;
  const textController = new AbortController();
  const textStream = new ReadableStream<Uint8Array>({
    pull() {
      return new Promise(() => {});
    },
    cancel() {
      textCanceled = true;
    },
  });
  const fakeFetch: typeof fetch = async () => new Response(textStream);
  const boundResponse = await fetchWithBoundSignal(fakeFetch, "https://example.test/data", {
    signal: textController.signal,
  });
  const timeoutErr = new Error("deadline");
  timeoutErr.name = "TimeoutError";
  setTimeout(() => textController.abort(timeoutErr), 20);

  // Notice: caller does NOT pass signal to readCappedBody — it inherits from boundResponse!
  await assert.rejects(
    () => readCappedBody(boundResponse, 1024),
    (err: unknown) => err instanceof CappedBodyAbortError && err.name === "TimeoutError",
  );
  assert.equal(textCanceled, true);

  // Binary readCappedBytes also inherits bound signal and cancels stream
  let bytesCanceled = false;
  const bytesController = new AbortController();
  const bytesStream = new ReadableStream<Uint8Array>({
    pull() {
      return new Promise(() => {});
    },
    cancel() {
      bytesCanceled = true;
    },
  });
  const bytesResponse = bindResponseSignal(new Response(bytesStream), bytesController.signal);
  setTimeout(() => bytesController.abort(timeoutErr), 20);
  await assert.rejects(
    () => readCappedBytes(bytesResponse, 1024),
    (err: unknown) => err instanceof CappedBodyAbortError && err.name === "TimeoutError",
  );
  assert.equal(bytesCanceled, true);
});

test("readCappedBody aborts immediately when signal is already aborted and cancels body", async () => {
  let canceled = false;
  const controller = new AbortController();
  const err = new Error("already timed out");
  err.name = "TimeoutError";
  controller.abort(err);
  const stream = new ReadableStream<Uint8Array>({
    cancel() {
      canceled = true;
    },
  });
  const response = new Response(stream);
  await assert.rejects(
    () => readCappedBody(response, 1024, controller.signal),
    (caught: unknown) => caught instanceof CappedBodyAbortError && caught.name === "TimeoutError",
  );
  assert.equal(canceled, true);
});

test("readCappedBytes returns exact bytes within cap and rejects oversized streams", async () => {
  const okRes = new Response(new Uint8Array([1, 2, 3, 4]));
  const ok = await readCappedBytes(okRes, 4);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual([...ok.bytes], [1, 2, 3, 4]);

  const tooBigRes = new Response(new Uint8Array([1, 2, 3, 4, 5]));
  assert.deepEqual(await readCappedBytes(tooBigRes, 4), { ok: false });
});
