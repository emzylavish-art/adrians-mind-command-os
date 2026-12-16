import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("build-workspace.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
test("an already-running Build task cannot trigger another operator request", async () => {
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "runBuild") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const [submitting, active] of [[true, false], [false, true]]) {
    let calls = 0;
    const context = { submittingBuild: { current: submitting }, active, setExecutionChoice: () => { throw Error("must not advance"); }, props: { operatorCommand: () => { calls++; } }, prompt: "task" };
    const run = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
    await run("saved"); assert.equal(calls, 0);
  }
});

for (const name of ["runBuild", "planWithGrok"]) test(`${name} stops after preflight if the Work session is gone or the account changed`, async () => {
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === name) fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const scenario of ["unmounted", "owner-changed"]) {
    let resolve; const wait = new Promise(r => { resolve = r; }); let notices = 0;
    const mounted = { current: true }, planOwner = { current: "owner" };
    const context = { submittingBuild: { current: false }, active: false, planFlight: { current: false }, mounted, planOwner, props: { ownerId: "owner", halted: false, operatorCommand: () => wait }, prompt: "task", setExecutionChoice: () => {}, setNotice: () => { notices++; } };
    const run = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
    const pending = name === "runBuild" ? run("saved") : run("task", [], false);
    if (scenario === "unmounted") mounted.current = false; else planOwner.current = "other";
    resolve(null); await pending;
    assert.equal(notices, 0);
  }
});

test("planning does not dispatch after an emergency stop during operator preflight", async () => {
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "planWithGrok") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let resolve, notice = ""; const wait = new Promise(r => { resolve = r; }); const haltedRef = { current: false };
  const context = { planFlight: { current: false }, props: { ownerId: "owner", halted: false, operatorCommand: () => wait }, mounted: { current: true }, planOwner: { current: "owner" }, haltedRef, setNotice: value => { notice = value; } };
  const run = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
  const pending = run("task", [], false); haltedRef.current = true; resolve(null); await pending;
  assert.match(notice, /No planning request was started/);
});

test("emergency stop during turn preparation prevents the planning model request", async () => {
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "planWithGrok") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let resolvePrepare, prepared = false, modelCalls = 0, notice = "";
  const prep = new Promise(resolve => { resolvePrepare = resolve; });
  const haltedRef = { current: false }, controller = new AbortController();
  const context = {
    planFlight: { current: false }, props: { ownerId: "owner", halted: false, operatorCommand: async () => null, composer: { images: [] } },
    mounted: { current: true }, planOwner: { current: "owner" }, haltedRef, setNotice: value => { notice = value; },
    withTaskFile: value => value, currentPlanContext: { current: { scope: null } }, activePlan: { current: null }, queuedPlan: { current: null },
    setPlanning: () => {}, planningController: { current: null }, boundAbortSignal: () => ({ signal: controller.signal, cleanup: () => {} }),
    workMedia: null, MAX_IMAGES_PER_TURN: 4, chatTurnBody: () => ({}), projectId: null, loadModeInstructions: () => ({}), preferenceStorage: {}, planningTier: null,
    crypto: { subtle: { digest: async () => new Uint8Array([1]).buffer } }, workStorageKey: () => "plan-key", planAttempts: { current: new Map() },
    sessionStorage: { getItem: () => null, setItem: () => {} }, getBearerToken: () => "", setLegacyReview: () => {}, setSeparatePlan: () => {},
    prepareTurnId: () => { prepared = true; return prep; }, consumeMindTurn: () => { modelCalls++; throw new Error("must not dispatch"); },
  };
  const run = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
  const pending = run("task", [], false);
  for (let i = 0; i < 20 && !prepared; i++) await Promise.resolve();
  assert.equal(prepared, true, `preparation reached: ${notice}`);
  haltedRef.current = true; resolvePrepare("turn-id"); await pending;
  assert.equal(modelCalls, 0); assert.match(notice, /No planning model request was started/);
});

test("Build stops after operator preflight while session close is pending or unconfirmed", async () => {
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "runBuild") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const [pending, review] of [[true, false], [false, true]]) {
    let resolve, notice = ""; const wait = new Promise(r => { resolve = r; });
    const context = { submittingBuild: { current: false }, active: false, mounted: { current: true }, planOwner: { current: "owner" }, props: { ownerId: "owner", operatorCommand: () => wait }, prompt: "task", setExecutionChoice: () => {}, sessionCloseFlight: { current: false }, sessionCloseReview: { current: false }, setNotice: value => { notice = value; } };
    const run = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
    const task = run("saved"); context.sessionCloseFlight.current = pending; context.sessionCloseReview.current = review; resolve(null); await task;
    assert.match(notice, /close is pending or unconfirmed/); assert.equal(context.submittingBuild.current, false);
  }
});
