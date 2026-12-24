import { TerminalRecoveryRegistry } from "../src/components/mind/work-terminal-registry.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const file = ts.createSourceFile("build-workspace.tsx", readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function compile(name, context) {
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === name) fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const js = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(context), `${js}; return target;`)(...Object.values(context));
}
function fixture(fetch) {
  const terminalRecoveryRegistry = new TerminalRecoveryRegistry();
  const gateLease = terminalRecoveryRegistry.begin("owner", null, "reviewed command");
  terminalRecoveryRegistry.approval("owner", gateLease, "id", false);
  const state = { notice: "", output: "previous", history: [], approval: { id: "id", token: "token", command: "reviewed command", hosted: false, scopeGeneration: 0, gateLease }, reference: null, review: false, busy: false, calls: 0 };
  const context = { terminalRecoveryRegistry, ownerKey: "owner", projectId: null, terminalLease: { current: gateLease }, props: { ownerId: "owner" }, terminalApproval: state.approval, terminalCommand: "reviewed command", terminalNeedsReview: false, terminalFlight: { current: false }, workScope: { current: { key: "scope", generation: 0 } }, haltedRef: { current: false }, mounted: { current: true }, planOwner: { current: "owner" }, currentDraftKey: { current: "scope" }, setFileNotice: value => { state.notice = value; }, setTerminalOutput: value => { state.output = value; }, setTerminalApproval: value => { state.approval = value; }, setTerminalReference: value => { state.reference = value; }, setTerminalNeedsReview: value => { state.review = value; }, setTerminalHistory: update => { state.history = update(state.history); }, setTerminalBusy: value => { state.busy = value; }, fetch: (...args) => { state.calls++; return fetch(...args); } };
  return { context, state };
}

test("terminal approval dispatch is single-flight and a lost response cannot be blindly retried", async () => {
  let reject; const pendingResponse = new Promise((_, fail) => { reject = fail; });
  const { context, state } = fixture(() => pendingResponse); const run = compile("approveTerminal", context);
  const pending = run(); await run(); assert.equal(state.calls, 1); assert.equal(state.approval, null); assert.equal(state.busy, true);
  reject(Error("lost response")); await pending;
  assert.equal(state.busy, false); assert.equal(state.approval, null); assert.deepEqual(state.reference, { id: "id", command: "reviewed command", hosted: false }); assert.deepEqual(state.history, []);
  assert.equal(state.review, true); assert.match(state.notice, /outcome is unconfirmed/); assert.match(state.notice, /history before issuing/);
});

test("terminal responses do not turn malformed or failed outcomes into completion", async () => {
  for (const scenario of ["malformed", "invalid-output", "error", "success", "owner-changed"]) {
    let resolve; const response = new Promise(done => { resolve = done; });
    const { context, state } = fixture(() => response); const run = compile("approveTerminal", context); const pending = run();
    if (scenario === "owner-changed") context.planOwner.current = "other";
    resolve({ ok: scenario !== "error", json: async () => scenario === "malformed" ? {} : scenario === "invalid-output" ? { ok: true, text: { unexpected: true } } : scenario === "error" ? { ok: false, error: "Runtime detail" } : { ok: true, text: "fixture output" } });
    await pending;
    if (scenario === "owner-changed") { assert.equal(state.output, ""); assert.deepEqual(state.history, []); continue; }
    if (scenario === "success") { assert.equal(state.review, false); assert.equal(state.history.length, 1); assert.match(state.notice, /reported completion/); }
    else { assert.equal(state.review, true); assert.deepEqual(state.history, []); assert.match(state.notice, /outcome may be unconfirmed/); if (scenario === "error") assert.match(state.notice, /Runtime detail/); }
  }
});

test("terminal approval requires the exact requested command and respects emergency stop", async () => {
  for (const scenario of ["mismatched-command", "missing-token", "valid", "halted"]) {
    const { context, state } = fixture(async () => ({ ok: true, json: async () => ({ ok: true, hosted: false, approval: { id: "id", token: scenario === "missing-token" ? "" : "token", command: scenario === "mismatched-command" ? "different" : "reviewed command" } }) }));
    context.terminalApproval = null; state.approval = null; context.terminalRecoveryRegistry.finish("owner", context.terminalLease.current); if (scenario === "halted") context.haltedRef.current = true;
    await compile("requestTerminalApproval", context)();
    if (scenario === "valid") { assert.equal(state.approval.command, "reviewed command"); assert.match(state.notice, /Review the exact command/); }
    else { assert.equal(state.approval, null); assert.match(state.notice, scenario === "halted" ? /Emergency stop/ : /could not be verified/); }
    if (scenario === "halted") assert.equal(state.calls, 0);
  }
});

test("terminal approval never dispatches from a stale owner or while halted", async () => {
  for (const scenario of ["owner", "unmounted", "halted"]) {
    const { context, state } = fixture(async () => { throw Error("should not dispatch"); });
    if (scenario === "owner") context.planOwner.current = "other";
    if (scenario === "unmounted") context.mounted.current = false;
    if (scenario === "halted") context.haltedRef.current = true;
    await compile("approveTerminal", context)();
    assert.equal(state.calls, 0); assert.ok(state.approval); assert.equal(state.busy, false);
  }
});

test("terminal and Git error notices are rendered inside their visible editor panels", () => {
  const source = file.text;
  assert.match(source, /panel === "terminal" \? <div className="space-y-3">\{fileNotice && <p role="status"/);
  assert.match(source, /panel === "changes" && fileNotice \? <p role="status"/);
  assert.match(source, /terminalApproval\.hosted \? "hosted workspace" : "paired computer"/);
  assert.match(source, /Approval discarded from this view\. It may remain pending/);
  assert.match(source, /Last submitted approval reference/);
});

test("an unconfirmed terminal outcome blocks new approvals until explicitly acknowledged", async () => {
  const { context, state } = fixture(async () => { throw Error("should not dispatch"); });
  context.terminalNeedsReview = true;
  await compile("approveTerminal", context)(); assert.equal(state.calls, 0); assert.match(state.notice, /previous terminal outcome is unconfirmed/);
  context.terminalApproval = null;
  await compile("requestTerminalApproval", context)(); assert.equal(state.calls, 0); assert.match(state.notice, /previous terminal outcome is unconfirmed/);
  assert.match(file.text, /I understand the outcome is unconfirmed/);
});

test("an approval prepared for an earlier Work project cannot be submitted after a scope change", async () => {
  const { context, state } = fixture(async () => { throw Error("must not dispatch"); });
  context.workScope.current = { key: "other-project", generation: 1 };
  await compile("approveTerminal", context)();
  assert.equal(state.calls, 0); assert.match(state.notice, /project changed/);
  context.workScope.current = { key: "scope", generation: 2 };
  await compile("approveTerminal", context)();
  assert.equal(state.calls, 0, "returning to the original project must not revive the stale approval");
  assert.match(file.text, /disabled=\{terminalBusy \|\| terminalApproval\.scopeGeneration !== workScope\.current\.generation\}/);
});

test("a project change during approval request releases the busy indicator and warns about pending approval", async () => {
  let resolve; const response = new Promise(done => { resolve = done; });
  const { context, state } = fixture(() => response); context.terminalApproval = null; state.approval = null; context.terminalRecoveryRegistry.finish("owner", context.terminalLease.current);
  const pending = compile("requestTerminalApproval", context)();
  context.workScope.current = { key: "other-project", generation: 1 };
  resolve({ ok: true, json: async () => ({ ok: true, approval: { id: "id", token: "token", command: "reviewed command" } }) });
  await pending;
  assert.equal(state.busy, false); assert.equal(state.approval, null); assert.match(state.notice, /approval may still be pending/);
});

test("a project change after terminal dispatch retains the reference and gates another approval", async () => {
  let resolve; const response = new Promise(done => { resolve = done; });
  const { context, state } = fixture(() => response); const pending = compile("approveTerminal", context)();
  context.workScope.current = { key: "scope", generation: 2 };
  resolve({ ok: true, json: async () => ({ ok: true, text: "reported completion" }) });
  await pending;
  assert.equal(state.busy, false); assert.equal(state.review, true); assert.equal(state.reference.id, "id");
  assert.deepEqual(state.history, []); assert.match(state.notice, /outcome is unconfirmed/);
});

test("approval resolving after unmount is retained for the next Work view without a token", async () => {
  let resolve; const response = new Promise(done => { resolve = done; });
  const { context, state } = fixture(() => response);
  context.terminalApproval = null; state.approval = null; context.terminalRecoveryRegistry.finish("owner", context.terminalLease.current);
  const pending = compile("requestTerminalApproval", context)();
  context.mounted.current = false;
  resolve({ ok: true, json: async () => ({ ok: true, hosted: true, approval: { id: "later-id", token: "private-token", command: "reviewed command" } }) });
  await pending;
  const record = context.terminalRecoveryRegistry.get("owner");
  assert.equal(record.phase, "review"); assert.equal(record.reference, "later-id");
  assert.doesNotMatch(JSON.stringify(record), /private-token/);
  assert.equal(context.terminalRecoveryRegistry.begin("owner", "new-project", "another"), null);
});

test("command completion after Work unmount requires runtime review in the next view", async () => {
  let resolve; const response = new Promise(done => { resolve = done; });
  const { context } = fixture(() => response);
  const pending = compile("approveTerminal", context)(); context.mounted.current = false;
  resolve({ ok: true, json: async () => ({ ok: true, text: "finished" }) }); await pending;
  const record = context.terminalRecoveryRegistry.get("owner");
  assert.equal(record.phase, "review"); assert.equal(record.reference, "id");
  assert.match(record.note, /Check runtime history/);
});
