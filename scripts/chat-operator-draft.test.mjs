import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("command-app.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

for (const name of ["sendCommand", "sendInChat"]) test(`${name} preserves edits and ignores an old-owner operator result`, async () => {
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === name) fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file);
  assert.ok(fn);
  const block = fn.body.statements.find(node => ts.isIfStatement(node) && node.expression.getText(file) === "!file && !images.length");
  assert.ok(block);
  const code = ts.transpileModule(`const target = async () => { ${block.getText(file)} return "fallthrough"; };`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const scenario of ["unchanged", "edited", "owner-changed", "unrecognized", "busy", "error", "stale"]) {
    let resolve; const deferred = new Promise(r => { resolve = r; });
    let current = " original ", notice = [], errors = [], records = [];
    const turnOwner = { current: "owner" }, operator = { executeComposer: () => deferred, isToolRequest: () => false };
    const context = { file: null, images: [], operator, text: "original", draft: " original ", active: { id: "chat" }, turnOwner, turnInFlight: { current: false }, draftOwner: "owner", setDraft: update => { current = update(current); }, setNotice: value => notice.push(value), setError: value => errors.push(value), recordToolTurn: (...args) => records.push(args) };
    const run = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
    const promise = run();
    if (scenario === "edited") current = "new draft";
    if (scenario === "owner-changed") turnOwner.current = "other";
    resolve(["busy", "error", "stale"].includes(scenario) ? { status: scenario } : { status: "result", receipt: scenario === "unrecognized" ? null : "fixture receipt" });
    const result = await promise;
    if (scenario === "unchanged") { assert.equal(current, ""); assert.deepEqual(notice, ["fixture receipt"]); assert.equal(records.length, 1); }
    if (scenario === "edited") { assert.equal(current, "new draft"); assert.equal(records.length, 1); }
    if (scenario === "owner-changed") { assert.equal(current, " original "); assert.deepEqual(notice, []); assert.deepEqual(records, []); assert.equal(result, undefined); }
    if (scenario === "busy") { assert.equal(current, " original "); assert.match(notice[0], /still being checked/); assert.deepEqual(records, []); }
    if (scenario === "error") { assert.equal(current, " original "); assert.match(errors[0], /could not be confirmed/); assert.deepEqual(records, []); }
    if (scenario === "stale") { assert.equal(current, " original "); assert.deepEqual(notice, []); assert.deepEqual(records, []); }
    if (scenario === "unrecognized") { assert.equal(current, " original "); assert.equal(result, "fallthrough"); }
  }
});
