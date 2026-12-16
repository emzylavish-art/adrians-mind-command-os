import assert from "node:assert/strict";
import { test } from "node:test";
import { runSpeakOutputStage, runSpeechOutputWithFallback } from "./speak-click.ts";

test("uses the explicitly enabled browser fallback after a cloud TTS failure", async () => {
  const calls: string[] = [];
  const result = await runSpeechOutputWithFallback({
    primaryProvider: "openai",
    fallbackProvider: "browser",
    freeOnly: false,
    aborted: false,
    primary: async () => { calls.push("openai"); throw new Error("synthetic provider outage"); },
    browserFallback: async () => { calls.push("browser"); return "local speech"; },
  });
  assert.deepEqual(calls, ["openai", "browser"]);
  assert.deepEqual(result, { result: "local speech", usedFallback: true });
});

test("does not fall back when disabled, free-only, interrupted, or already using browser speech", async () => {
  const cases = [
    { primaryProvider: "openai", fallbackProvider: null, freeOnly: false, aborted: false },
    { primaryProvider: "openai", fallbackProvider: "browser" as const, freeOnly: true, aborted: false },
    { primaryProvider: "openai", fallbackProvider: "browser" as const, freeOnly: false, aborted: true },
    { primaryProvider: "browser", fallbackProvider: "browser" as const, freeOnly: false, aborted: false },
  ];
  for (const policy of cases) {
    let fallbackCalls = 0;
    await assert.rejects(() => runSpeechOutputWithFallback({
      ...policy,
      primary: async () => { throw new Error("primary failed"); },
      browserFallback: async () => { fallbackCalls++; return "should not run"; },
    }), /primary failed/);
    assert.equal(fallbackCalls, 0);
  }
});

test("does not invoke fallback after a successful primary provider", async () => {
  let fallbackCalls = 0;
  const result = await runSpeechOutputWithFallback({
    primaryProvider: "xai",
    fallbackProvider: "browser",
    freeOnly: false,
    aborted: false,
    primary: async () => "cloud audio",
    browserFallback: async () => { fallbackCalls++; return "local speech"; },
  });
  assert.deepEqual(result, { result: "cloud audio", usedFallback: false });
  assert.equal(fallbackCalls, 0);
});

test("rechecks live free-only and abort state after the primary request fails", async () => {
  let freeOnly = false;
  let aborted = false;
  let fallbackCalls = 0;
  await assert.rejects(() => runSpeechOutputWithFallback({
    primaryProvider: "openai",
    fallbackProvider: "browser",
    freeOnly: () => freeOnly,
    aborted: () => aborted,
    primary: async () => { freeOnly = true; throw new Error("primary failed"); },
    browserFallback: async () => { fallbackCalls++; return "local speech"; },
  }), /primary failed/);
  assert.equal(fallbackCalls, 0);
  freeOnly = false;
  aborted = false;
  const result = await runSpeechOutputWithFallback({
    primaryProvider: "openai",
    fallbackProvider: "browser",
    freeOnly: () => freeOnly,
    aborted: () => aborted,
    primary: async () => { aborted = true; throw new Error("primary failed"); },
    browserFallback: async () => { fallbackCalls++; return "local speech"; },
  }).catch(error => ({ error: error.message }));
  assert.deepEqual(result, { error: "primary failed" });
  assert.equal(fallbackCalls, 0);
});


test("Speak output stage validates audio and records the actual primary provider", async () => {
  let selectedProvider = "";
  const result = await runSpeakOutputStage({
    primaryProvider: "openai",
    fallbackProvider: null,
    freeOnly: () => false,
    aborted: () => false,
    primary: async () => ({ ok: true, audio: "  audio-bytes  ", provider: "openai" }),
    onPrimaryProvider: (provider) => { selectedProvider = provider; },
    browserFallback: async () => ({ ok: true, audio: "browser" }),
  });
  assert.deepEqual(result, { ok: true, audio: "  audio-bytes  ", provider: "openai" });
  assert.equal(selectedProvider, "openai");
});

test("Speak output stage rejects an empty successful provider response and does not silently fallback", async () => {
  let fallbackCalls = 0;
  await assert.rejects(() => runSpeakOutputStage({
    primaryProvider: "openai",
    fallbackProvider: null,
    freeOnly: () => false,
    aborted: () => false,
    primary: async () => ({ ok: true, audio: "   " }),
    onPrimaryProvider: () => {},
    browserFallback: async () => { fallbackCalls++; return { ok: true, audio: "browser" }; },
  }), /provider returned no audio/i);
  assert.equal(fallbackCalls, 0);
});
