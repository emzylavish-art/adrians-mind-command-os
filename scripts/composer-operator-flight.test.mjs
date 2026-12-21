import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/components/mind/eve-control.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("eve-control.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "executeComposer") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

test("composer operator refuses concurrent dispatch and isolates owner changes", async () => {
  const requests = [], composerFlight = { current: null }, live = { current: { owner: "a" } }, options = { owner: "a" };
  const execute = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
  const run = new Function("composerFlight", "live", "options", "execute", `${code}; return target;`)(composerFlight, live, options, execute);
  const first = run("first");
  assert.deepEqual(await run("duplicate"), { status: "busy" });
  assert.equal(requests.length, 1);
  live.current.owner = "b"; options.owner = "b";
  const second = run("second owner");
  assert.equal(requests.length, 2);
  requests[0].resolve("old receipt");
  assert.deepEqual(await first, { status: "stale" });
  assert.deepEqual(await run("duplicate second"), { status: "busy" }, "old completion must not release the new owner's flight");
  requests[1].resolve("new receipt");
  assert.deepEqual(await second, { status: "result", receipt: "new receipt" });
  const third = run("failure"); requests[2].reject(new Error("network"));
  assert.deepEqual(await third, { status: "error" });
  const fourth = run("after failure"); requests[3].resolve(null);
  assert.deepEqual(await fourth, { status: "result", receipt: null });
});

test("an account switch invalidates a pending token even if the original owner returns", async () => {
  let invalidation;
  function visit(node) {
    if (ts.isIfStatement(node) && node.expression.getText(file) === "composerFlight.current && composerFlight.current.owner !== options.owner") invalidation = node;
    if (!invalidation) ts.forEachChild(node, visit);
  }
  visit(file); assert.ok(invalidation);
  const invalidate = new Function("composerFlight", "options", ts.transpileModule(invalidation.getText(file), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText);
  const composerFlight = { current: null }, options = { owner: "a" }, live = { current: { owner: "a" } };
  let resolve;
  const execute = () => new Promise(r => { resolve = r; });
  const run = new Function("composerFlight", "live", "options", "execute", `${code}; return target;`)(composerFlight, live, options, execute);
  const first = run("first");
  options.owner = live.current.owner = "b"; invalidate(composerFlight, options);
  options.owner = live.current.owner = "a"; invalidate(composerFlight, options);
  resolve("old result");
  assert.deepEqual(await first, { status: "stale" });
});

test("Work stops before continuing on busy, failure or stale operator outcomes", async () => {
  let work; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "executeWork") work = node; if (!work) ts.forEachChild(node, visit); } visit(file); assert.ok(work);
  const workCode = ts.transpileModule(`const target = ${work.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const [attempt, expected] of [[{ status: "result", receipt: null }, null], [{ status: "result", receipt: "done" }, "done"], [{ status: "busy" }, /still being checked/], [{ status: "error" }, /could not be confirmed/], [{ status: "stale" }, ""]]) {
    const run = new Function("executeComposer", `${workCode}; return target;`)(async () => attempt);
    const result = await run("task");
    if (expected instanceof RegExp) assert.match(result, expected); else assert.equal(result, expected);
  }
});
