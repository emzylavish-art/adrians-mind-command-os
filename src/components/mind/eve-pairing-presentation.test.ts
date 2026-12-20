import assert from "node:assert/strict";
import test from "node:test";
import { eveComputerDecision, evePairingStatus } from "./eve-pairing-presentation.ts";

test("pairing state distinguishes confirmed status from failed or malformed responses", () => {
  assert.equal(evePairingStatus(true, { card: { paired: true } }), "paired");
  assert.equal(evePairingStatus(true, { card: { paired: false } }), "not_paired");
  for (const data of [null, {}, { card: {} }, { card: { paired: "false" } }]) assert.equal(evePairingStatus(true, data), "unavailable");
  assert.equal(evePairingStatus(false, { card: { paired: true } }), "unavailable");
});

test("unknown pairing remains blocked without claiming no computer is paired", () => {
  for (const state of ["checking", "unavailable"] as const) {
    const decision = eveComputerDecision("move the mouse", false, state);
    assert.equal(decision.kind, "refused");
    assert.match(decision.message, /could not be confirmed/);
    assert.match(eveComputerDecision("move the mouse", true, state).message, /Emergency stop/);
    assert.equal(eveComputerDecision("what time is it?", false, state).kind, "none");
  }
  assert.match(eveComputerDecision("move the mouse", false, "not_paired").message, /No computer is paired/);
  assert.equal(eveComputerDecision("move the mouse", false, "paired").kind, "proposal");
});
