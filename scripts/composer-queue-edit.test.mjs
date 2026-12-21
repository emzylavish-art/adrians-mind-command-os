import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/components/mind/composer-queue.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("composer-queue.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

test("a failed queue edit save keeps the edited text and reports the failure", () => {
  let button, alert;
  function visit(node) {
    if (ts.isJsxElement(node) && node.children.some(child => child.getText(file).trim() === "Save edit")) button = node;
    if (ts.isJsxElement(node) && node.getText(file).includes("{edit.error}") && node.openingElement.attributes.properties.some(attr => attr.name?.getText(file) === "role" && attr.initializer?.getText(file) === '"alert"')) alert = node;
    ts.forEachChild(node, visit);
  }
  visit(file); assert.ok(button); assert.match(alert.getText(file), /edit\.error/);
  const handler = button.openingElement.attributes.properties.find(attr => attr.name?.getText(file) === "onClick").initializer.expression.getText(file);
  const code = ts.transpileModule(`const target = ${handler};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const saved of [false, true]) {
    const edit = { id: "id", text: "unsaved changes" }, item = { id: "id" };
    let updated;
    const onEdit = (id, text) => { assert.equal(id, "id"); assert.equal(text, edit.text); return saved; };
    const run = new Function("onEdit", "item", "edit", "setEdit", `${code}; return target;`)(onEdit, item, edit, value => { updated = value; });
    run();
    if (saved) assert.equal(updated, null);
    else { assert.equal(updated.text, edit.text); assert.match(updated.error, /Could not save/); }
  }
});
