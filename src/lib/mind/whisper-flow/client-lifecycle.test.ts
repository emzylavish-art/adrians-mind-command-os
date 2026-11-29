import assert from "node:assert/strict";
import { it } from "node:test";
import { transcribeWhisperChunk } from "./client.ts";
const chunk = {blob: new Blob(["x".repeat(64)]), mime: "audio/webm", sequence: 1};

it("does not retry an unconfirmed transcription request automatically", async () => {
  let calls = 0;
  const result = await transcribeWhisperChunk(chunk, async () => {
    calls++;
    return {ok: false, error: "Network timeout"};
  });
  assert.equal(result.ok, false);
  assert.equal(calls, 1);
});

it("does not dispatch canceled chunks and forwards the session signal", async () => {
  const controller = new AbortController();
  let calls = 0;
  const transcribe = async (input: {signal?: AbortSignal}) => {
    calls++;
    assert.equal(input.signal, controller.signal);
    return {ok: true as const, text: "hello"};
  };
  assert.equal((await transcribeWhisperChunk(chunk, transcribe, {signal: controller.signal})).ok, true);
  controller.abort();
  await assert.rejects(transcribeWhisperChunk(chunk, transcribe, {signal: controller.signal}), {name: "AbortError"});
  assert.equal(calls, 1);
});
