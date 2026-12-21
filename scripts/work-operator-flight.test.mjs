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
