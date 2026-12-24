import assert from "node:assert/strict";
import { test } from "node:test";
import { OPUS_MT_URL, translateWithOpus } from "./voice-translator.ts";

const MAX_TRANSLATION_BYTES = 128_000;

test("Opus-MT translator cancels oversized replies and does not claim a translation", async () => {
  let reads = 0;
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(reads === 1 ? MAX_TRANSLATION_BYTES : 1));
    },
    cancel() { canceled = true; },
  }, { highWaterMark: 0 });
  const result = await translateWithOpus("Hello world", "es", (async (url) => {
    assert.equal(url, OPUS_MT_URL);
    return new Response(stream, { status: 200 });
  }) as typeof fetch);
  assert.equal(result.text, null);
  assert.equal(result.weightsLoaded, false);
  assert.match(result.note, /oversized translation.*Nothing was sent to Google/i);
  assert.equal(reads, 2);
  assert.equal(canceled, true);
});

test("Opus-MT translator accepts a bounded successful translation", async () => {
  const result = await translateWithOpus("Hello world", "es", (async () => new Response(JSON.stringify({
    ok: true, weightsLoaded: true, text: "Hola mundo", pair: "en-es",
  }), { status: 200 })) as typeof fetch);
  assert.equal(result.text, "Hola mundo");
  assert.equal(result.weightsLoaded, true);
});
