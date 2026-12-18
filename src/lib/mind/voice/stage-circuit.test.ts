import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CircuitRegistry } from "../integration-resilience.ts";
import { admitVoiceStage, voiceStageKey, voiceStagePausedMessage } from "./stage-circuit.ts";

describe("voice stage circuit", () => {
  it("admits anonymous calls when no registry is supplied", () => {
    const admission = admitVoiceStage(null, "owner-x", "tts");
    assert.equal(admission.allowed, true);
    if (admission.allowed) admission.finish({ ok: false, error: "anything" });
  });

  it("pauses a stage after repeated upstream failures and closes on success", () => {
    let clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = voiceStageKey("owner-s", "stt");
    for (let attempt = 0; attempt < 2; attempt++) {
      const admission = admitVoiceStage(circuits, "owner-s", "stt");
      assert.equal(admission.allowed, true);
      if (admission.allowed) admission.finish({ ok: false, error: "Voice returned 503. Nothing was played." });
    }
    assert.equal(circuits.snapshot(key)?.state, "open");
    const paused = admitVoiceStage(circuits, "owner-s", "stt");
    assert.equal(paused.allowed, false);
    if (!paused.allowed) assert.equal(paused.error, voiceStagePausedMessage("stt", paused.retryAt));
    if (!paused.allowed) assert.match(paused.error, /paused after repeated upstream failures/);
    clock += 6_000;
    const trial = admitVoiceStage(circuits, "owner-s", "stt");
    assert.equal(trial.allowed, true);
    if (trial.allowed) trial.finish({ ok: true });
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });

  it("does not count a validation, key-missing or auth refusal as an upstream failure", () => {
    const circuits = new CircuitRegistry({ now: () => 0, failureThreshold: 1 });
    for (const refusal of [
      { ok: false, error: "Nothing to read." },
      { ok: false, error: "No speech key is configured. Nothing was played." },
      { ok: false, error: "Voice returned 401. Nothing was played." },
    ]) {
      const admission = admitVoiceStage(circuits, "owner-r", "tts");
      assert.equal(admission.allowed, true);
      if (admission.allowed) admission.finish(refusal);
    }
    assert.equal(circuits.snapshot(voiceStageKey("owner-r", "tts"))?.state, "closed");
  });

  it("counts a rate_limited or network_failure transcription code", () => {
    const circuits = new CircuitRegistry({ now: () => 0, failureThreshold: 2 });
    for (const code of ["rate_limited", "network_failure"]) {
      const admission = admitVoiceStage(circuits, "owner-c", "stt");
      if (admission.allowed) admission.finish({ ok: false, error: "upstream", code });
    }
    assert.equal(circuits.snapshot(voiceStageKey("owner-c", "stt"))?.state, "open");
  });
});
