import assert from "node:assert/strict";
import test from "node:test";
import { resolveSelectedSpeechCredential, speakSelected, transcribeSelected } from "./provider-selection.server.ts";

const token = "vps-test-token-012345678901234567890123456789";

test("Local VPS credential requires HTTPS, explicit remote opt-in and a 32+ character secret", async () => {
  const good = await resolveSelectedSpeechCredential("owner-1", "local-vps", { env: { VOICE_CLONE_LOCAL_URL: "https://voice.example.test", VOICE_CLONE_API_TOKEN: token, VOICE_CLONE_ALLOW_REMOTE: "1" } });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.provider, "local-vps");
    assert.equal(good.baseUrl, "https://voice.example.test");
    assert.equal(good.token, token);
  }
  const http = await resolveSelectedSpeechCredential("owner-1", "local-vps", { env: { VOICE_CLONE_LOCAL_URL: "http://voice.example.test", VOICE_CLONE_API_TOKEN: token, VOICE_CLONE_ALLOW_REMOTE: "1" } });
  assert.equal(http.ok, false);
  const missingToken = await resolveSelectedSpeechCredential("owner-1", "local-vps", { env: { VOICE_CLONE_LOCAL_URL: "https://voice.example.test", VOICE_CLONE_ALLOW_REMOTE: "1" } });
  assert.equal(missingToken.ok, false);
});

test("Local VPS is output-only and does not masquerade as a transcription provider", async () => {
  const selected = { ok: true as const, provider: "local-vps" as const, baseUrl: "https://voice.example.test", token };
  const transcribed = await transcribeSelected({ selected, bytes: new Uint8Array([1,2,3]) });
  assert.equal(transcribed.ok, false);
  if (!transcribed.ok) assert.match(transcribed.error, /output-only/i);
  const spoken = await speakSelected({ selected, text: "Speak this.", fetchImpl: async (_url, init) => {
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + token);
    return new Response(new Uint8Array(64), { status: 200, headers: { "content-type": "audio/wav", "x-voice-engine": "kokoro" } });
  } });
  assert.equal(spoken.ok, true);
  if (spoken.ok) {
    assert.equal(spoken.provider, "Local speech · kokoro");
    assert.equal("engine" in spoken ? spoken.engine : null, "kokoro");
    assert.equal(spoken.mime, "audio/wav");
  }
});
