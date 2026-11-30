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
  for (const key of ["elapsedDays","paused","gateMet","bridgeFresh","bridgeAgeMs","openPositions"] as const) assert.equal(v[key], null);
  assert.equal("email" in v, false);
  assert.equal("token" in v, false);
});

import { BOOK_MESSAGE, BOOK_TTL_MS, readPaperBook, shareBook, sharedBook, clearSharedBook, subscribeSharedBook, tradingReadIntent, tradingReadReceipt } from "./trading-overview.ts";

const bookMessage = { type: BOOK_MESSAGE, nonce, summary: {
  ...valid.summary, positions: [{ symbol: "BTC-USDT", status: "open", size: 1, secret: "excluded" }],
  decisions: [{ symbol: "BTC-USDT", direction: "flat", judges: [{ role: "technical", direction: "flat", confidence: .8 }] }],
  agents: [{ name: "risk", loaded: true, heartbeatAge: 3 }],
  curve: [{ date: "2026-11-30", equity: 0 }], forecasts: null, transactions: [{ kind: "deposit", amount: 1 }],
  risk: [{ name: "max_position_fraction", value: .2 }], gate: { closedTrades: 0, approval: false }, metrics: { fees: .1 }, audit: [], actions:[{action:"halt",state:"pulled",status:null,secret:"excluded"}], checks:[{name:"backup",ok:false,reason:"not configured"}], clockStartedAt:"2026-11-28T00:00:00Z", pauseReason:"manual pause",humanAlert:false,
} };
test("v2 projects only permitted bounded records", () => {
  const b = readPaperBook(bookMessage, nonce);
  assert.ok(b);
  assert.equal(b.positions?.[0].symbol, "BTC-USDT");
  assert.equal(b.positions?.[0].secret, undefined);
  assert.equal(b.decisions?.[0].judges?.[0].confidence, .8);
  assert.equal(b.forecasts, null);
  assert.equal(b.curve?.[0].equity, 0);
  assert.equal(b.gate?.approval, false);
  assert.equal(readPaperBook(bookMessage, "wrong"), null);
  assert.equal(readPaperBook({ ...bookMessage, type: OVERVIEW_MESSAGE }, nonce), null);
  assert.equal(readPaperBook({ ...bookMessage, summary: { ...bookMessage.summary, liveLocked: false } }, nonce), null);
});
test("v2 member cannot receive owner datasets, even if provided in the input", () => {
  const b = readPaperBook({ ...bookMessage, summary: { ...bookMessage.summary, role: "member" } }, nonce);
  assert.ok(b);
  for (const key of ["positions","decisions","agents","curve","forecasts","risk","gate","metrics","audit","actions","checks","clockStartedAt","pauseReason","humanAlert","openPositions"] as const) assert.equal(b[key], null);
  assert.equal(b.transactions?.[0].amount, 1);
});
test("shared book is scoped, expires, and clears without local persistence", () => {
  clearSharedBook();
  const b = readPaperBook(bookMessage, nonce)!;
  assert.equal(shareBook("dev-user", b, 1000), false);
  assert.equal(shareBook("owner-1", b, 1000), true);
  assert.equal(sharedBook("owner-2", 1001), null);
  assert.equal(sharedBook("owner-1", 1001)?.book.equity, 0);
  assert.equal(sharedBook("owner-1", 1000 + BOOK_TTL_MS), null);
  shareBook("owner-1", b, 2000);
  clearSharedBook();
  assert.equal(sharedBook("owner-1", 2001), null);
});
test("explicit trading queries route to read-only receipts without accepting write instructions", () => {
  assert.equal(tradingReadIntent("What is my paper account balance?"), "capital");
  assert.equal(tradingReadIntent("What are the latest trading forecasts?"), "forecasts");
  assert.equal(tradingReadIntent("Why did trading Risk reject a trade?"), "risk");
  assert.equal(tradingReadIntent("Trading architecture"), "architecture");
  assert.equal(tradingReadIntent("Check my trading runtime"), "health");
  assert.equal(tradingReadIntent("Which trades are open?"), "positions");
  assert.equal(tradingReadIntent("Show trading control receipts"), "controls");
  for (const input of ["Buy BTC", "Place a trading order", "Build a trading bot", "Change trading risk", "What is a trading strategy?", "How does stock trading work?", "Explain trading in general", "What are fleet management best practices?"]) {
    assert.equal(tradingReadIntent(input), null);
  }
  clearSharedBook();
  assert.match(tradingReadReceipt("capital", "owner-1", false, 1000), /not shared or has expired/);
  shareBook("owner-1", readPaperBook(bookMessage, nonce)!, 1000);
  assert.match(tradingReadReceipt("capital", "owner-1", false, 1001), /Paper equity \(USDT\): 0/);
  assert.match(tradingReadReceipt("decisions", "owner-1", false, 1001), /Judge votes/);
  assert.match(tradingReadReceipt("capital", "owner-2", false, 1001), /not shared/);
  assert.match(tradingReadReceipt("capital", "owner-1", true, 1001), /Emergency stop/);
  assert.match(tradingReadReceipt("forecasts", "owner-1", false, 1001), /unavailable/);
  clearSharedBook();
});

test("shared control receipts and infrastructure evidence contain only allowed fields", () => {
  const b=readPaperBook(bookMessage,nonce)!;
  assert.equal(b.actions?.[0].action,"halt");
  assert.equal(b.actions?.[0].secret,undefined);
  assert.equal(b.checks?.[0].ok,false);
  assert.equal(b.humanAlert,false);
  shareBook("owner-1",b,1000);
  assert.match(tradingReadReceipt("controls","owner-1",false,1001),/proof of runtime effect/);
  assert.match(tradingReadReceipt("health","owner-1",false,1001),/not configured/);
  clearSharedBook();
});
test("book listeners unsubscribe and report share and clear", () => {
  clearSharedBook();let changes=0;
  const off=subscribeSharedBook(()=>{changes++});
  shareBook("owner-1",readPaperBook(bookMessage,nonce)!,1000);
  clearSharedBook();off();
  shareBook("owner-1",readPaperBook(bookMessage,nonce)!,2000);
  clearSharedBook();assert.equal(changes,2);
});
