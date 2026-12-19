import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { CircuitRegistry } from "../integration-resilience.ts";
import { admitVoiceStage, voiceStageKey } from "./stage-circuit.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const source = readFileSync(join(root, "src/lib/mind/voice/call.server.ts"), "utf8");

describe("voice call route circuit gating", () => {
  it("admits both speech turns on the tts stage, transcription on stt, and the answer on the owner grok provider breaker", () => {
    const ttsAdmissions = source.match(/admitVoiceStage\(circuits, userId, "tts"\)/g) ?? [];
    const sttAdmissions = source.match(/admitVoiceStage\(circuits, userId, "stt"\)/g) ?? [];
    assert.equal(ttsAdmissions.length, 2, "caller prompt and spoken reply both admit on the tts stage");
    assert.equal(sttAdmissions.length, 1, "caller audio transcription admits on the stt stage");
    assert.match(source, /const answerKey = "owner:" \+ userId \+ ":grok";/);
    assert.match(source, /providerCircuits\.admit\(answerKey\)/);
    assert.match(source, /providerCircuits\.success\(answerKey\)/);
    assert.match(source, /providerCircuits\.failure\(answerKey, \{ status: chatStatus, retryAfterHeader: chatStatus === 429 \? chat\.retryAfterHeader \?\? null : null \}\)/);
    // A non-retryable refusal or unreadable 2xx answer must release a half-open trial.
    assert.match(source, /\} else \{\s*\/\/[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*providerCircuits\.success\(answerKey\);/);
    assert.doesNotMatch(source, /could not be read\|timed out/, "an unreadable 2xx body is not an upstream outage");
  });

  it("settles each admitted breaker when a local step throws before an answer", () => {
    assert.match(source, /speechStage\.finish\(\{ ok: false, error: "The speech stage failed locally\." \}\)/);
    assert.match(source, /transcriptionStage\.finish\(\{ ok: false, error: "The transcription stage failed locally\." \}\)/);
    assert.match(source, /providerCircuits\.success\(answerKey\);/);
    assert.match(source, /replyStage\.finish\(\{ ok: false, error: "The speech stage failed locally\." \}\)/);
  });

  it("production defaults to the shared registries and allows injected ones for tests", () => {
    assert.match(source, /sharedIntegrationCircuits, sharedProviderCircuits/);
    assert.match(source, /deps\.circuits === undefined \? sharedIntegrationCircuits : deps\.circuits/);
    assert.match(source, /deps\.providerCircuits \?\? sharedProviderCircuits/);
  });

  it("a paused tts stage returns a paused response and never counts a refusal as an upstream failure", () => {
    let clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = voiceStageKey("caller-owner", "tts");
    const first = admitVoiceStage(circuits, "caller-owner", "tts");
    assert.equal(first.allowed, true);
    if (first.allowed) first.finish({ ok: false, error: "Voice returned 503. Nothing was played." });
    assert.equal(circuits.snapshot(key)?.state, "open");
    const paused = admitVoiceStage(circuits, "caller-owner", "tts");
    assert.equal(paused.allowed, false);
    if (!paused.allowed) assert.match(paused.error, /paused after repeated upstream failures/);
    clock += 6_000;
    const trial = admitVoiceStage(circuits, "caller-owner", "tts");
    assert.equal(trial.allowed, true);
  });
});
