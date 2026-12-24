import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("command-app.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let effect; function visit(node) { if (ts.isCallExpression(node) && node.expression.getText(file) === "useEffect" && node.arguments[1]?.getText(file) === "[ready, draftOwner]" && node.arguments[0].getText(file).includes("notionStatus()")) effect = node.arguments[0]; if (!effect) ts.forEachChild(node, visit); } visit(file); assert.ok(effect);
const js = ts.transpileModule(`const run = ${effect.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const pending = [], values = [], failures = []; let state = null;
  const context = { ready: true, draftOwner: "owner", turnOwner: { current: "owner" }, notionEpoch: { current: 0 }, setNotion: v => { state = typeof v === "function" ? v(state) : v; values.push(state); }, notionStatus: () => new Promise((resolve, reject) => pending.push({ resolve, reject })), reportFailureRef: { current: (...args) => failures.push(args) } };
  const run = new Function(...Object.keys(context), `${js}; return run;`)(...Object.values(context));
  const cleanup = run(); return { context, pending, values, failures, cleanup };
}
const connected = { state: "connected", detail: "fixture" };
test("Notion status from before disconnect, owner change, away-and-back or unmount is discarded", async () => {
  for (const scenario of ["disconnect", "owner", "away-and-back", "unmount"]) {
    const f = fixture();
    if (scenario === "disconnect") f.context.notionEpoch.current++;
    if (scenario === "owner") f.context.turnOwner.current = "other";
    if (scenario === "away-and-back") f.context.notionEpoch.current += 2;
    if (scenario === "unmount") f.cleanup();
    f.pending[0].resolve(connected); await tick(); assert.deepEqual(f.values, [null], scenario);
  }
});
test("a current status updates and a stale failure cannot offer a retry", async () => {
  const f = fixture(); f.pending[0].resolve(connected); await tick(); assert.deepEqual(f.values, [null, connected]);
  const stale = fixture(); stale.context.notionEpoch.current++; stale.pending[0].reject(Error("lost")); await tick(); assert.equal(stale.failures.length, 0);
});
test("retry is single-generation and cannot run after a disconnect", async () => {
  const f = fixture(); f.pending[0].reject(Error("lost")); await tick(); assert.equal(f.failures.length, 1);
  const retry = f.failures[0][3]; retry(); retry(); assert.equal(f.pending.length, 2);
  f.context.notionEpoch.current++; f.pending[1].resolve(connected); await tick(); assert.ok(!f.values.includes(connected)); retry(); assert.equal(f.pending.length, 2);
});
test("an older status check cannot replace newer Notion evidence from an interaction", async () => {
  for (const result of ["resolved", "signed-out", "lost"]) {
    const f = fixture(); f.context.setNotion(connected);
    if (result === "resolved") f.pending[0].resolve({ state: "disconnected", detail: "old" });
    else f.pending[0].reject(Error(result === "signed-out" ? "Sign in required" : "network lost"));
    await tick(); assert.deepEqual(f.values.at(-1), connected, result);
  }
});
test("queued Notion state updater rechecks scope when React applies it", async () => {
  let resolve, updater; const turnOwner = { current: "owner" }, notionEpoch = { current: 0 };
  const context = { ready: true, draftOwner: "owner", turnOwner, notionEpoch, setNotion: value => { if (typeof value === "function") updater = value; }, notionStatus: () => new Promise(done => { resolve = done; }), reportFailureRef: { current: () => {} } };
  const run = new Function(...Object.keys(context), `${js}; return run;`)(...Object.values(context)); run(); resolve(connected); await tick(); assert.equal(typeof updater, "function"); notionEpoch.current++; assert.equal(updater(null), null);
});
