import { test } from "node:test";
import assert from "node:assert/strict";
import { readPaperOverview, OVERVIEW_MESSAGE } from "./trading-overview.ts";

const nonce = "sample-nonce";
const valid = { type: OVERVIEW_MESSAGE, nonce, summary: {
  role: "owner", hasSnapshot: true, liveLocked: true, bridgeFresh: false,
  bridgeAgeMs: 240001, generatedAt: "2026-11-30T00:00:00Z",
  equity: 0, cash: 12.5, openPositions: 2, paused: false, gateMet: false, elapsedDays: 0,
} };
test("accepts explicitly locked paper summaries without losing zero or false values", () => {
  const v = readPaperOverview(valid, nonce);
  assert.equal(v?.equity, 0);
  assert.equal(v?.cash, 12.5);
  assert.equal(v?.bridgeFresh, false);
  assert.equal(v?.paused, false);
  assert.equal(v?.elapsedDays, 0);
  assert.equal(v?.liveLocked, true);
});
test("rejects an unexpected message, nonce, role or unlocked mode", () => {
  for (const value of [null, [], {}, {...valid, nonce: "other"}, {...valid, type: "other"},
    {...valid, summary: {...valid.summary, role: "admin"}},
    {...valid, summary: {...valid.summary, liveLocked: false}},
    {...valid, summary: {...valid.summary, hasSnapshot: undefined}}]) {
    assert.equal(readPaperOverview(value, nonce), null);
  }
});
test("does not invent financial values or accept malformed numbers or dates", () => {
  const v = readPaperOverview({...valid, summary: {...valid.summary, equity: "20", cash: NaN,
    openPositions: -1, elapsedDays: 1.5, bridgeAgeMs: -2, generatedAt: "yesterday"}}, nonce);
  assert.equal(v?.equity, null);
  assert.equal(v?.cash, null);
  assert.equal(v?.openPositions, null);
  assert.equal(v?.elapsedDays, null);
  assert.equal(v?.bridgeAgeMs, null);
  assert.equal(v?.generatedAt, null);
});
test("missing books cannot surface figures or fleet controls", () => {
  const v = readPaperOverview({...valid, summary: {...valid.summary, hasSnapshot: false}}, nonce);
  assert.ok(v);
  for (const key of ["equity","cash","openPositions","elapsedDays","paused","gateMet","bridgeFresh","generatedAt","bridgeAgeMs"] as const) {
    assert.equal(v[key], null);
  }
});
test("separate member books do not inherit owner fleet status", () => {
  const v = readPaperOverview({...valid, summary: {...valid.summary, role: "member", email: "not-shared", token: "not-shared"}}, nonce);
  assert.ok(v);
  assert.equal(v.role, "member");
  assert.equal(v.cash, 12.5);
  for (const key of ["elapsedDays","paused","gateMet","bridgeFresh","bridgeAgeMs"] as const) assert.equal(v[key], null);
  assert.equal("email" in v, false);
  assert.equal("token" in v, false);
});
