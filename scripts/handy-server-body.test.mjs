import assert from "node:assert/strict";
import test from "node:test";
import { HANDY_MAX_AUDIO_BYTES, readBoundedAudioBody } from "../desktop/engines/handy-http.mjs";

function request(chunks, contentLength) {
  let resumed = 0;
  return {
    headers: contentLength === undefined ? {} : { "content-length": String(contentLength) },
    resumed: () => resumed,
    resume() { resumed++; },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield Buffer.from(chunk);
    },
  };
}

test("Handy accepts a body exactly at the configured byte limit", async () => {
  const body = Buffer.alloc(HANDY_MAX_AUDIO_BYTES, 7);
  const req = request([body.subarray(0, 100), body.subarray(100)], body.length);
  const result = await readBoundedAudioBody(req);
  assert.equal(result.length, HANDY_MAX_AUDIO_BYTES);
  assert.equal(result[0], 7);
  assert.equal(result.at(-1), 7);
});

test("Handy rejects an oversized Content-Length before reading the request", async () => {
  const req = request([Buffer.alloc(64)], HANDY_MAX_AUDIO_BYTES + 1);
  await assert.rejects(readBoundedAudioBody(req), error => error.statusCode === 413);
  assert.equal(req.resumed(), 1);
});

test("Handy rejects a streamed body that exceeds the limit even when the header is absent", async () => {
  const req = request([Buffer.alloc(40), Buffer.alloc(40)]);
  await assert.rejects(readBoundedAudioBody(req, 64), error => error.statusCode === 413);
  assert.equal(req.resumed(), 1);
});

test("Handy body reader rejects invalid limits rather than disabling the cap", async () => {
  await assert.rejects(readBoundedAudioBody(request([]), 0), RangeError);
  await assert.rejects(readBoundedAudioBody(request([]), Number.MAX_SAFE_INTEGER + 1), RangeError);
});
