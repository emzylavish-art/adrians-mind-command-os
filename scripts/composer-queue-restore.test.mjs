import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/components/mind/composer-queue.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("composer-queue.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
test("queue stays open and reports a failed move to draft", () => {
  let button; function visit(node) { if (ts.isJsxElement(node) && node.children.some(child => child.getText(file).trim() === "To draft")) button = node; ts.forEachChild(node, visit); } visit(file); assert.ok(button);
  const handler = button.openingElement.attributes.properties.find(attr => attr.name?.getText(file) === "onClick").initializer.expression.getText(file);
  const code = ts.transpileModule(`const target = ${handler};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const success of [false, true]) {
    let closed = false, error = null;
    const run = new Function("onRestore", "item", "close", "setRestoreError", `${code}; return target;`)(id => { assert.equal(id, "item"); return success; }, { id: "item" }, () => { closed = true; }, value => { error = value; });
    run(); assert.equal(closed, success); assert.equal(error, success ? null : "item");
  }
});

test("chat restoration keeps the queued dispatch binding on storage failure and does not replace whitespace", () => {
  const app = ts.createSourceFile("command-app.tsx", readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "restoreChatQueue") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(app); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(app)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const scenario of ["storage-fails", "whitespace", "success"]) {
    let deleted = false, restored;
    const context = { draft: scenario === "whitespace" ? " " : "", staged: null, pendingImages: [], queuedDrafts: [{ id: "id", text: "queued" }], readCue: value => value, hasCueAttachments: () => false, cueRef: { current: { delete: () => { deleted = true; } } }, setQueuedDrafts: () => scenario !== "storage-fails", setDraft: value => { restored = value; }, setStaged: () => {}, setPendingImages: () => {}, setNotice: () => {} };
    const run = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
    assert.equal(run("id"), scenario === "success");
    assert.equal(deleted, scenario === "success");
    assert.equal(restored, scenario === "success" ? "queued" : undefined);
  }
});
