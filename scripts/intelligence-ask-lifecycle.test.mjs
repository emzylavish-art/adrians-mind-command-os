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
  const pending = new Promise((r) => { resolve = r; }); let resolveReceipt; const heldReceipt = new Promise(r => { resolveReceipt = r; });
  const replies = [], busy = [], drafts = [], receipts = [];
  const owner = { current: "owner-a" }, request = { current: 0 }, flight = { current: false };
  const context = { ask: "question", onAsk: (_text, callback) => { calls++; stream = callback; return pending; }, askBusy: false, askFlight: flight, askRequest: request, askOwner: owner, ownerId: "owner-a", workspace: { halted: false }, pairingStatus: "unavailable", eveComputerDecision: () => ({ kind: "none" }), setAskBusy: (value) => busy.push(value), setAskReply: (value) => replies.push(value), setAsk: (value) => drafts.push(value), setReceipts: (value) => receipts.push(value), parseEveReceipts: body => body.ok === true && body.receipts.every(row => row && typeof row.id === "string" && typeof row.state === "string" && typeof row.action === "string" && typeof row.detail === "string") ? body.receipts : null, receiptWriteEpoch: { current: 0 }, receiptScope: { current: { owner: "owner-a", generation: 0 } }, setReceiptListStatus: () => {}, fetch: () => heldReceipt };
  const ask = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
  const event = { preventDefault() {} };
  const first = ask(event); await ask(event);
  assert.equal(calls, 1);
  assert.deepEqual(busy, [true]);
  owner.current = "owner-b"; request.current++; context.receiptScope.current = { owner: "owner-b", generation: 1 };
  stream("late old answer"); resolveReceipt({ ok: true, json: async () => ({ ok: true, receipt: { id: "old", state: "EXECUTED", action: "ask", detail: "fixture" } }) }); resolve({ ok: true, text: "old answer" }); await first; await new Promise(r => setTimeout(r, 0));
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
    const context = { ask: "question", onAsk: async (_text, show) => { calls++; show("streamed"); return { ok: true, text: "final" }; }, askBusy: false, askFlight: { current: false }, askRequest: { current: 0 }, askOwner: { current: "owner" }, ownerId: "owner", workspace: { halted: false }, pairingStatus: "unavailable", eveComputerDecision: () => refusal ? { kind: "refused", message: "Nothing moved." } : { kind: "none" }, setAskBusy: (value) => busy.push(value), setAskReply: (value) => replies.push(value), setAsk: (value) => drafts.push(value), setReceipts: (update) => receipts.push(update([])), parseEveReceipts: body => body.ok === true && body.receipts.every(row => row && typeof row.id === "string" && typeof row.state === "string" && typeof row.action === "string" && typeof row.detail === "string") ? body.receipts : null, receiptWriteEpoch: { current: 0 }, receiptScope: { current: { owner: "owner", generation: 0 } }, setReceiptListStatus: () => {}, fetch: async (_url, options) => { receiptCalls++; const body = JSON.parse(options.body); if (refusal && body.action === "computer-control") await held; return { ok: true, json: async () => ({ ok: true, receipt: { id: "receipt", state: "EXECUTED", action: "ask-eve", detail: "fixture" } }) }; } };
    const ask = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
    const event = { preventDefault() {} };
    const first = ask(event);
    if (refusal) { await ask(event); assert.equal(receiptCalls, 1); resolveReceipt(); }
    await first;
    assert.deepEqual(busy, [true, false]);
    assert.deepEqual(replies, refusal ? ["Nothing moved."] : ["EVE is answering.", "streamed", "final"]);
    assert.deepEqual(drafts, refusal ? [] : [""]);
    assert.equal(calls, refusal ? 0 : 1);
    assert.equal(receipts.length, refusal ? 1 : 2);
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

test("EVE keeps answers while rejecting malformed or unconfirmed recorded receipts", async () => {
  const ts = await import("typescript"); const source = readFileSync(new URL("../src/components/mind/eve-workbench.tsx", import.meta.url), "utf8");
  const file = ts.createSourceFile("eve-workbench.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let fn, parser;
  function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "askEve") fn = node; if (ts.isFunctionDeclaration(node) && node.name?.text === "parseEveReceipts") parser = node; ts.forEachChild(node, visit); } visit(file); assert.ok(fn); assert.ok(parser);
  const js = text => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const parseEveReceipts = new Function(`${js(parser.getText(file))};return parseEveReceipts;`)(); const code = js(`const target = ${fn.getText(file)};`);
  const valid = { id: "id", state: "EXECUTED", action: "ask-eve", detail: "shown" };
  for (const refusal of [false, true]) for (const body of [{ ok: true, receipt: valid }, { receipt: valid }, { ok: true, receipt: { id: "id", state: {} } }, null]) {
    let rows = [valid], status = "ready"; const replies = [], epoch = { current: 0 };
    const ctx = { ask: "question", onAsk: async () => ({ ok: true, text: "answer" }), askBusy: false, askFlight: { current: false }, askRequest: { current: 0 }, askOwner: { current: "owner" }, ownerId: "owner", workspace: { halted: false }, pairingStatus: "unavailable", eveComputerDecision: () => refusal ? { kind: "refused", message: "Nothing moved." } : { kind: "none" }, setAskBusy: () => {}, setAskReply: value => replies.push(value), setAsk: () => {}, setReceipts: update => { rows = update(rows); }, parseEveReceipts, receiptWriteEpoch: epoch, receiptScope: { current: { owner: "owner", generation: 0 } }, setReceiptListStatus: value => { status = value; }, fetch: async () => ({ ok: body !== null, json: async () => body }) };
    await new Function(...Object.keys(ctx), `${code};return target;`)(...Object.values(ctx))({ preventDefault() {} });
    assert.equal(replies.at(-1), refusal ? "Nothing moved." : "answer"); assert.deepEqual(rows, [valid]); assert.equal(status, body?.ok === true && body.receipt === valid ? "ready" : "unavailable"); assert.equal(epoch.current, body?.ok === true && body.receipt === valid ? 0 : refusal ? 1 : 2);
  }
});

test("a queued receipt state update cannot insert into a different owner", async () => {
  const ts = await import("typescript"); const source = readFileSync(new URL("../src/components/mind/eve-workbench.tsx", import.meta.url), "utf8"); const file = ts.createSourceFile("eve-workbench.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let fn;
  function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "askEve") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let update; const owner = { current: "owner-a" }, request = { current: 0 }, receipt = { id: "receipt", state: "EXECUTED", action: "ask-eve", detail: "answer" };
  const ctx = { ask: "question", onAsk: async () => ({ ok: true, text: "answer" }), askBusy: false, askFlight: { current: false }, askRequest: request, askOwner: owner, ownerId: "owner-a", workspace: { halted: false }, pairingStatus: "unavailable", eveComputerDecision: () => ({ kind: "none" }), setAskBusy: () => {}, setAskReply: () => {}, setAsk: () => {}, setReceipts: value => { update = value; }, parseEveReceipts: body => body.ok === true ? body.receipts : null, receiptWriteEpoch: { current: 0 }, receiptScope: { current: { owner: "owner-a", generation: 0 } }, setReceiptListStatus: () => {}, fetch: async () => ({ ok: true, json: async () => ({ ok: true, receipt }) }) };
  await new Function(...Object.keys(ctx), `${code};return target;`)(...Object.values(ctx))({ preventDefault() {} }); assert.ok(update);
  owner.current = "owner-b"; request.current++; ctx.receiptScope.current = { owner: "owner-b", generation: 1 }; const existing = [{ id: "new-owner" }]; assert.equal(update(existing), existing);
});

test("late proposed receipt settles without blocking the answer and remains scoped to its owner", async () => {
  const ts = await import("typescript"); const source = readFileSync(new URL("../src/components/mind/eve-workbench.tsx", import.meta.url), "utf8"); const file = ts.createSourceFile("eve-workbench.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let fn, parser;
  function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "askEve") fn = node; if (ts.isFunctionDeclaration(node) && node.name?.text === "parseEveReceipts") parser = node; ts.forEachChild(node, visit); } visit(file); assert.ok(fn); assert.ok(parser);
  const js = text => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText; const parseEveReceipts = new Function(`${js(parser.getText(file))};return parseEveReceipts;`)(); const code = js(`const target = ${fn.getText(file)};`);
  for (const outcome of ["valid", "failed", "other-owner", "unmounted"]) {
    let resolveProposed, rows = [], status = "ready"; const held = new Promise(r => { resolveProposed = r; }), reply = [], epoch = { current: 0 }, scope = { current: { owner: "owner", generation: 0 } }, request = { current: 0 };
    const executed = { id: "executed", state: "EXECUTED", action: "ask-eve", detail: "answer" }, proposed = { id: "proposed", state: "PROPOSED", action: "ask-eve", detail: "question" };
    const ctx = { ask: "question", onAsk: async () => ({ ok: true, text: "answer" }), askBusy: false, askFlight: { current: false }, askRequest: request, askOwner: { current: "owner" }, ownerId: "owner", workspace: { halted: false }, pairingStatus: "unavailable", eveComputerDecision: () => ({ kind: "none" }), setAskBusy: () => {}, setAskReply: v => reply.push(v), setAsk: () => {}, setReceipts: update => { rows = update(rows); }, parseEveReceipts, receiptWriteEpoch: epoch, receiptScope: scope, setReceiptListStatus: v => { status = v; }, fetch: (_url, options) => JSON.parse(options.body).state === "PROPOSED" ? held : Promise.resolve({ ok: true, json: async () => ({ ok: true, receipt: executed }) }) };
    await new Function(...Object.keys(ctx), `${code};return target;`)(...Object.values(ctx))({ preventDefault() {} }); assert.equal(reply.at(-1), "answer"); assert.deepEqual(rows, [executed]);
    request.current++; if (outcome === "other-owner") scope.current = { owner: "other", generation: 1 }; if (outcome === "unmounted") scope.current.generation++;
    resolveProposed(outcome === "failed" ? { ok: false } : { ok: true, json: async () => ({ ok: true, receipt: proposed }) }); await new Promise(r => setTimeout(r, 0));
    if (outcome === "valid") assert.deepEqual(rows, [proposed, executed]); else assert.deepEqual(rows, [executed]);
    assert.equal(status, outcome === "failed" ? "unavailable" : "ready"); assert.equal(epoch.current, outcome === "failed" ? 1 : 0);
  }
});
