import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Intelligence prevents duplicate asks and ignores old-owner streaming and results", async () => {
  const ts = await import("typescript");
  const source = readFileSync(new URL("../src/components/mind/eve-workbench.tsx", import.meta.url), "utf8");
  const file = ts.createSourceFile("eve-workbench.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn;
  function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "askEve") fn = node; if (!fn) ts.forEachChild(node, visit); }
  visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let resolve, stream, calls = 0;
  const pending = new Promise((r) => { resolve = r; });
  const replies = [], busy = [], drafts = [], receipts = [];
  const owner = { current: "owner-a" }, request = { current: 0 }, flight = { current: false };
  const context = { ask: "question", onAsk: (_text, callback) => { calls++; stream = callback; return pending; }, askBusy: false, askFlight: flight, askRequest: request, askOwner: owner, ownerId: "owner-a", workspace: { halted: false }, pairingStatus: "unavailable", eveComputerDecision: () => ({ kind: "none" }), setAskBusy: (value) => busy.push(value), setAskReply: (value) => replies.push(value), setAsk: (value) => drafts.push(value), setReceipts: (value) => receipts.push(value), fetch: async () => ({ ok: true, json: async () => ({ ok: true, receipt: { id: "receipt" } }) }) };
  const ask = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
  const event = { preventDefault() {} };
  const first = ask(event); await ask(event);
  assert.equal(calls, 1);
  assert.deepEqual(busy, [true]);
  owner.current = "owner-b"; request.current++;
  stream("late old answer"); resolve({ ok: true, text: "old answer" }); await first;
  assert.deepEqual(replies, ["EVE is answering."]);
  assert.deepEqual(drafts, []);
  assert.deepEqual(receipts, []);
  assert.deepEqual(busy, [true]);
});

test("Intelligence retains normal replies and serializes computer-control refusal receipts", async () => {
  const ts = await import("typescript");
  const source = readFileSync(new URL("../src/components/mind/eve-workbench.tsx", import.meta.url), "utf8");
  const file = ts.createSourceFile("eve-workbench.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn;
  function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "askEve") fn = node; if (!fn) ts.forEachChild(node, visit); }
  visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const refusal of [false, true]) {
    let resolveReceipt, calls = 0, receiptCalls = 0;
    const held = new Promise((resolve) => { resolveReceipt = resolve; });
    const replies = [], busy = [], drafts = [], receipts = [];
    const context = { ask: "question", onAsk: async (_text, show) => { calls++; show("streamed"); return { ok: true, text: "final" }; }, askBusy: false, askFlight: { current: false }, askRequest: { current: 0 }, askOwner: { current: "owner" }, ownerId: "owner", workspace: { halted: false }, pairingStatus: "unavailable", eveComputerDecision: () => refusal ? { kind: "refused", message: "Nothing moved." } : { kind: "none" }, setAskBusy: (value) => busy.push(value), setAskReply: (value) => replies.push(value), setAsk: (value) => drafts.push(value), setReceipts: (update) => receipts.push(update([])), fetch: async (_url, options) => { receiptCalls++; const body = JSON.parse(options.body); if (refusal && body.action === "computer-control") await held; return { ok: true, json: async () => ({ ok: true, receipt: { id: "receipt" } }) }; } };
    const ask = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
    const event = { preventDefault() {} };
    const first = ask(event);
    if (refusal) { await ask(event); assert.equal(receiptCalls, 1); resolveReceipt(); }
    await first;
    assert.deepEqual(busy, [true, false]);
    assert.deepEqual(replies, refusal ? ["Nothing moved."] : ["EVE is answering.", "streamed", "final"]);
    assert.deepEqual(drafts, refusal ? [] : [""]);
    assert.equal(calls, refusal ? 0 : 1);
    assert.equal(receipts.length, 1);
  }
});

test("Intelligence answer playback does not start for a different owner", async () => {
  const ts = await import("typescript");
  const source = readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8");
  const file = ts.createSourceFile("command-app.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback, keyed = false;
  function visit(node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(file) === "EveWorkbench") {
      keyed = node.attributes.properties.some((attr) => ts.isJsxAttribute(attr) && attr.name.text === "key");
      const attr = node.attributes.properties.find((item) => ts.isJsxAttribute(item) && item.name.text === "onAsk");
      callback = attr?.initializer?.expression;
    }
    if (!callback) ts.forEachChild(node, visit);
  }
  visit(file); assert.ok(callback); assert.ok(keyed, "owner changes remount the workbench");
  const code = ts.transpileModule(`const target = ${callback.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let resolveTurn, playback = 0, shown = 0;
  const owner = { current: "a" };
  const onAsk = new Function("turnOwner", "speakChatTurn", "speak", `${code}; return target;`)(owner, () => new Promise((resolve) => { resolveTurn = resolve; }), () => { playback++; });
  const result = onAsk("question", () => { shown++; });
  owner.current = "b";
  resolveTurn({ ok: true, text: "old answer" });
  assert.equal((await result).ok, false);
  assert.equal(playback, 0); assert.equal(shown, 0);
});
