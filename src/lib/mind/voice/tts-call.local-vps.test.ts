import assert from "node:assert/strict";
import test from "node:test";
import { callLocalVpsTts } from "./tts-call.ts";

const token = "voice-service-test-token-012345678901234567890123456789";

test("Local VPS TTS sends its bearer token and accepts only bounded WAV output", async () => {
  let auth = "";
  const result = await callLocalVpsTts({
    text: "Hello from Adrian.", baseUrl: "https://voice.example.test/", token,
    fetchImpl: async (_url, init) => {
      auth = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(new Uint8Array(64), { status: 200, headers: { "content-type": "audio/wav" } });
    },
  });
  assert.equal(auth, "Bearer " + token);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.mime, "audio/wav");
});

test("Local VPS TTS rejects missing credentials, bad MIME and failed requests", async () => {
  const missing = await callLocalVpsTts({ text: "Hello", baseUrl: "https://voice.example.test", token: "short" });
  assert.equal(missing.ok, false);
  const wrongMime = await callLocalVpsTts({
    text: "Hello", baseUrl: "https://voice.example.test", token,
    fetchImpl: async () => new Response("not audio", { status: 200, headers: { "content-type": "text/plain" } }),
  });
  assert.equal(wrongMime.ok, false);
  const offline = await callLocalVpsTts({
    text: "Hello", baseUrl: "https://voice.example.test", token,
    fetchImpl: async () => { throw new Error("offline"); },
  });
  assert.equal(offline.ok, false);
});

test("Local VPS TTS refuses redirects and oversized streamed bodies without content-length", async () => {
  let seenRedirect: RequestRedirect | undefined;
  const oversized = await callLocalVpsTts({
    text: "Hello", baseUrl: "https://voice.example.test", token,
    fetchImpl: async (_url, init) => {
      seenRedirect = init?.redirect;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(2_500_000));
          controller.enqueue(new Uint8Array(2_500_000));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "audio/wav" } });
    },
  });
  assert.equal(seenRedirect, "error");
  assert.equal(oversized.ok, false);
});
