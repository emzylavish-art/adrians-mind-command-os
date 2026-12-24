import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/components/mind/eve-workbench.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("eve-workbench.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let parser, effect;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === "parseEveReceipts") parser = node;
  if (ts.isCallExpression(node) && node.expression.getText(file) === "useEffect" && node.getText(file).includes('operation: "list"')) effect = node.arguments[0];
  ts.forEachChild(node, visit);
}
visit(file);
assert.ok(parser); assert.ok(effect);
const transpile = (text) => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const parse = new Function(`${transpile(parser.getText(file))}; return parseEveReceipts;`)();
const effectCode = transpile(`const target = ${effect.getText(file)};`);
const receipt = (id) => ({ id, state: "EXECUTED", action: "ask-eve", detail: id });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
function setup(response, ownerId = "owner") {
  let rows = [], status; let pending = response; const fetch = () => pending; const receiptWriteEpoch = { current: 0 };
  const run = new Function("ownerId", "setReceipts", "setReceiptListStatus", "fetch", "parseEveReceipts", "receiptWriteEpoch", `${effectCode}; return target;`)(ownerId, (value) => { rows = typeof value === "function" ? value(rows) : value; }, (value) => { status = value; }, fetch, parse, receiptWriteEpoch);
  const cleanup = run();
  return { cleanup, retry(next) { pending = next; return run(); }, get rows() { return rows; }, get status() { return status; }, add(row) { rows = [row, ...rows]; }, failWrite() { receiptWriteEpoch.current++; status = "unavailable"; } };
}

test("receipt parsing rejects malformed responses", () => {
  assert.equal(parse({ ok: false, receipts: [] }), null);
  assert.equal(parse({ ok: true, receipts: [{ id: "x" }] }), null);
  assert.equal(parse({ ok: true, receipts: [{ ...receipt("x"), id: " " }] }), null);
  assert.deepEqual(parse({ ok: true, receipts: [receipt("x")] }), [receipt("x")]);
});

test("receipt list distinguishes empty, unauthenticated and unavailable checks", async () => {
  for (const [response, expected] of [
    [{ ok: true, json: async () => ({ ok: true, receipts: [] }) }, "ready"],
    [{ ok: false, status: 401 }, "sign-in"],
    [{ ok: false, status: 500 }, "unavailable"],
    [{ ok: false, status: 403 }, "unavailable"],
    [{ ok: true, json: async () => ({ ok: true, receipts: [{}] }) }, "unavailable"],
  ]) {
    const state = setup(Promise.resolve(response)); assert.equal(state.status, "checking"); await flush(); assert.equal(state.status, expected);
  }
  const signedOut = setup(Promise.resolve(null), null); assert.equal(signedOut.status, "sign-in");
});

test("delayed list preserves newly recorded receipts and canceled requests do not update", async () => {
  let resolve; const held = new Promise((r) => { resolve = r; });
  const state = setup(held); state.add(receipt("new"));
  resolve({ ok: true, json: async () => ({ ok: true, receipts: [receipt("new"), receipt("old")] }) });
  await flush(); assert.deepEqual(state.rows.map((row) => row.id), ["new", "old"]); assert.equal(state.status, "ready");
  let resolveLate; const late = setup(new Promise((r) => { resolveLate = r; })); late.cleanup();
  resolveLate({ ok: true, json: async () => ({ ok: true, receipts: [receipt("old-owner")] }) }); await flush();
  assert.deepEqual(late.rows, []); assert.equal(late.status, "checking");
});

test("retry preserves returned receipts and reports a later successful check", async () => {
  const state = setup(Promise.resolve({ ok: false, status: 500 }));
  await flush(); assert.equal(state.status, "unavailable");
  state.add(receipt("recorded")); state.cleanup();
  let resolve; const retry = new Promise((r) => { resolve = r; });
  state.retry(retry);
  assert.equal(state.status, "checking"); assert.deepEqual(state.rows.map((row) => row.id), ["recorded"]);
  resolve({ ok: true, json: async () => ({ ok: true, receipts: [receipt("older")] }) });
  await flush(); assert.equal(state.status, "ready"); assert.deepEqual(state.rows.map((row) => row.id), ["recorded", "older"]);
  assert.match(source, /receiptListStatus === "unavailable" && <button[^>]+onClick=\{\(\) => setReceiptListAttempt/);
  assert.match(source, /\[ownerId, receiptListAttempt\]/);
});

test("a list started before an unconfirmed write cannot clear the warning", async () => {
  let resolve; const held = new Promise(r => { resolve = r; }); const state = setup(held); state.add(receipt("existing")); state.failWrite();
  resolve({ ok: true, json: async () => ({ ok: true, receipts: [] }) }); await flush(); assert.equal(state.status, "unavailable"); assert.deepEqual(state.rows.map(row => row.id), ["existing"]);
  state.cleanup(); state.retry(Promise.resolve({ ok: true, json: async () => ({ ok: true, receipts: [receipt("x"), receipt("x")] }) })); await flush(); assert.equal(state.status, "ready"); assert.deepEqual(state.rows.map(row => row.id), ["existing", "x"]);
});
