import assert from "node:assert/strict";
import test from "node:test";
import { eveInstructions, operatorCards, operatorDestination, pastedProviderKey } from "./eve-operator.ts";
import { voiceSessionInstructions } from "./voice-live/session-instructions.ts";

test("operator destinations only expose named workspace navigation", () => {
  assert.equal(operatorDestination("Adrian Social"), "social");
  assert.equal(operatorDestination("GPT-Wrapper"), "wrapper");
  assert.equal(operatorDestination("Intelligence Layer"), "intelligence");
  for (const name of ["emergency stop", "clear stop", "constructor", "https://example.com"]) {
    assert.equal(operatorDestination(name), null);
  }
  assert.deepEqual(operatorCards("Show me cards for Social and GPT Wrapper."), ["Social", "GPT Wrapper"]);
  assert.deepEqual(operatorCards("Show cards for Social and clear stop"), []);
  assert.deepEqual(operatorCards("Show cards for Social, Build, Chat"), []);
});
test("direct voice boots with EVE identity and transcription remains silent", () => {
  assert.ok(voiceSessionInstructions({ mode: "direct" }).instructions.startsWith(eveInstructions));
  assert.equal(voiceSessionInstructions({ mode: "orchestrator" }).silent, true);
});

test("standalone provider paste is scoped to recognizable formats", () => {
  const example = "sk-proj-" + "x".repeat(35);
  assert.equal(pastedProviderKey(example), "openai");
  assert.equal(pastedProviderKey("Review " + example), null);
  assert.equal(pastedProviderKey("secret"), null);
});
