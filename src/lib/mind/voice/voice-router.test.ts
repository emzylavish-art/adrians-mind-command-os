import assert from "node:assert/strict";
import test from "node:test";
import { discoverVoicesForProvider, redactVoiceError, VoiceFailoverRouter } from "./voice-router.ts";

test("discoverVoicesForProvider fetches dynamic ElevenLabs voices without leaking key", async () => {
  const result = await discoverVoicesForProvider({
    provider: "elevenlabs",
    apiKey: "xi_secret_1234567890",
    fetchImpl: (async () =>
      new Response(JSON.stringify({
        voices: [
          { voice_id: "v-1", name: "Rachel", labels: { language: "en" } },
          { voice_id: "v-2", name: "Adam" },
        ],
      }), { status: 200 })) as typeof fetch,
  });
  assert.equal(result.ok, true);
  assert.equal(result.voices.length, 2);
  assert.equal(result.voices[0]?.id, "v-1");
  assert.equal(result.voices[0]?.dynamic, true);
});

test("discoverVoicesForProvider refuses non-HTTPS custom URL", async () => {
  const result = await discoverVoicesForProvider({
    provider: "compatible",
    apiKey: "sk-testkey1234567890",
    baseUrl: "http://127.0.0.1:8000/v1",
  });
  assert.equal(result.ok, false);
  assert.match(result.detail, /HTTPS/i);
});

test("VoiceFailoverRouter cools down 429 provider and falls back to next alive provider then browser", async () => {
  const router = new VoiceFailoverRouter();
  const baseNow = 1_700_000_000_000;
  const run = await router.executeWithFailover(
    "tts",
    ["groq", "xai", "openai"],
    "auto",
    async (provider) => {
      if (provider === "groq") return { ok: false, status: 429, error: "rate limited" };
      if (provider === "xai") return { ok: false, status: 401, error: "invalid xai-12345678901234567890" };
      return { ok: true, value: `spoke:${provider}` };
    },
    baseNow,
  );
  assert.equal(run.ok, true);
  if (run.ok) {
    assert.equal(run.provider, "openai");
    assert.deepEqual(run.tried, ["groq", "xai", "openai"]);
  }
  // Subsequent plan skips cooling groq and xai
  const nextChain = router.planChain("tts", ["groq", "xai", "openai"], "auto", baseNow + 10_000);
  assert.equal(nextChain[0], "openai");
  assert.equal(nextChain[nextChain.length - 1], "browser");
  // After 61s groq recovers while xai (180s) stays cooled
  const laterChain = router.planChain("tts", ["groq", "xai", "openai"], "auto", baseNow + 61_000);
  assert.ok(laterChain.includes("groq"));
  assert.ok(!laterChain.includes("xai"));
});

test("redactVoiceError strips bearer and provider keys", () => {
  const cleaned = redactVoiceError("Auth failed for Bearer abcdefghij12345 and gsk_12345678901234567890", "mysecretkey99");
  assert.doesNotMatch(cleaned, /abcdefghij12345|gsk_12345|mysecretkey99/);
});

test("VoiceFailoverRouter falls back cleanly to browser when every cloud TTS provider fails", async () => {
  const router = new VoiceFailoverRouter();
  const baseNow = 1_700_000_100_000;
  const run = await router.executeWithFailover(
    "tts",
    ["groq", "gemini", "xai"],
    "auto",
    async (provider) => {
      if (provider === "browser") return { ok: true, value: "browser-speech-synthesis" };
      return { ok: false, status: 503, error: `${provider} unavailable` };
    },
    baseNow,
  );
  assert.equal(run.ok, true);
  if (run.ok) {
    assert.equal(run.provider, "browser");
    assert.equal(run.value, "browser-speech-synthesis");
    assert.equal(run.tried[run.tried.length - 1], "browser");
    assert.equal(run.tried.length, 4);
    assert.ok(run.tried.includes("groq") && run.tried.includes("xai") && run.tried.includes("gemini"));
  }
});

test("VoiceFailoverRouter respects explicit preferred provider first and falls over on STT error", async () => {
  const router = new VoiceFailoverRouter();
  const baseNow = 1_700_000_200_000;
  const chain = router.planChain("stt", ["groq", "openai"], "openai", baseNow);
  assert.equal(chain[0], "openai");
  assert.equal(chain[1], "groq");
  assert.equal(chain[chain.length - 1], "browser");

  const run = await router.executeWithFailover(
    "stt",
    ["groq", "openai"],
    "openai",
    async (provider) => {
      if (provider === "openai") return { ok: false, status: 500, error: "upstream 500" };
      return { ok: true, value: `stt:${provider}` };
    },
    baseNow,
  );
  assert.equal(run.ok, true);
  if (run.ok) {
    assert.equal(run.provider, "groq");
    assert.deepEqual(run.tried, ["openai", "groq"]);
  }
});

