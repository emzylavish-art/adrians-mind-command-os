import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const file = ts.createSourceFile("eve-workbench.tsx", readFileSync(new URL("../src/components/mind/eve-workbench.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "stepServerCopy") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
const js = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function fixture(runDurableCorePass) {
  const state = { notes: [], busy: [], review: [] };
  const context = { serverFlight: { current: false }, serverMounted: { current: true }, serverScope: { current: { owner: "owner", generation: 0 } }, ownerId: "owner", serverReview: { current: false },
    setServerBusy: value => state.busy.push(value), setServerNote: value => state.notes.push(value), setServerNeedsReview: value => state.review.push(value), runDurableCorePass };
  return { context, state, run: new Function(...Object.keys(context), `${js}; return target;`)(...Object.values(context)) };
}

test("a lost saved-server-pass response is unconfirmed, single-flight and gated", async () => {
  let reject, calls = 0; const response = new Promise((_, fail) => { reject = fail; });
  const { context, state, run } = fixture(() => { calls++; return response; });
  const first = run(); await run(); assert.equal(calls, 1); reject(Error("lost")); await first;
  assert.deepEqual(state.busy, [true, false]); assert.deepEqual(state.review, [true]); assert.equal(context.serverReview.current, true);
  assert.match(state.notes.at(-1), /outcome is unconfirmed/); assert.doesNotMatch(state.notes.at(-1), /Nothing was marked complete/);
  await run(); assert.equal(calls, 1); assert.match(state.notes.at(-1), /Check the saved server workspace/);
  assert.match(file.text, /disabled=\{serverBusy \|\| serverNeedsReview\}/);
  assert.match(file.text, /earlier server-pass outcome is still unconfirmed/);
});

test("only a confirmed server response is described as complete; failure and malformed responses remain unconfirmed", async () => {
  for (const scenario of ["success", "error", "malformed"]) {
    const result = scenario === "success" ? { ok: true, message: "Server reported a pass." } : scenario === "error" ? { ok: false, error: "Server detail." } : { ok: true };
    const { context, state, run } = fixture(async () => result); await run();
    if (scenario === "success") { assert.equal(context.serverReview.current, false); assert.match(state.notes.at(-1), /Server reported a pass/); assert.match(state.notes.at(-1), /browser workspace was not replaced/); }
    else { assert.equal(context.serverReview.current, true); assert.match(state.notes.at(-1), /unconfirmed/); if (scenario === "error") assert.match(state.notes.at(-1), /Server detail/); }
  }
});

test("a late pass response cannot update a different owner or a remounted scope", async () => {
  for (const scenario of ["owner", "away-and-back", "unmounted"]) {
    let resolve; const response = new Promise(done => { resolve = done; });
    const { context, state, run } = fixture(() => response); const pending = run();
    if (scenario === "owner") context.serverScope.current = { owner: "other", generation: 1 };
    if (scenario === "away-and-back") context.serverScope.current = { owner: "owner", generation: 2 };
    if (scenario === "unmounted") context.serverMounted.current = false;
    resolve({ ok: true, message: "old account" }); await pending;
    assert.deepEqual(state.notes, [null]); assert.deepEqual(state.review, []); assert.equal(context.serverFlight.current, false);
    if (scenario === "unmounted") assert.deepEqual(state.busy, [true]); else assert.deepEqual(state.busy, [true, false]);
  }
});
