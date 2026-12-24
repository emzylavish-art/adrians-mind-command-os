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

test("closing a queue with a changed edit preserves it until save or cancel", () => {
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "close") fn = node; ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const scenario of ["changed", "unchanged", "removed", "claimed", "none"]) {
    const edit = scenario === "none" ? null : { id: "id", text: scenario === "unchanged" ? "original" : "new", original: "original" }; let nextEdit = edit, closed = false;
    const context = { removalReview: null, edit, items: scenario === "removed" ? [] : [{ id: "id", text: "original", claimed: scenario === "claimed" }], setEdit: value => { nextEdit = value; }, setRestoreError: () => {}, setChangeError: () => {}, setOpen: value => { closed = !value; } };
    new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context))();
    if (["changed", "removed", "claimed"].includes(scenario)) { assert.equal(closed, false); assert.equal(nextEdit.text, "new"); assert.match(nextEdit.error, /Save or cancel/); }
    else { assert.equal(closed, true); assert.equal(nextEdit, null); }
  }
});

test("another queue edit cannot replace text already being edited", () => {
  let button; function visit(node) { if (ts.isJsxElement(node) && node.children.some(child => child.getText(file).trim() === "Edit")) button = node; ts.forEachChild(node, visit); } visit(file); assert.ok(button);
  const attrs = button.openingElement.attributes.properties;
  assert.match(attrs.find(attr => attr.name?.getText(file) === "disabled").getText(file), /Boolean\(edit \|\| removalReview\)/);
  const handler = attrs.find(attr => attr.name?.getText(file) === "onClick").initializer.expression.getText(file);
  const code = ts.transpileModule(`const target = ${handler};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let changed = false; const context = { removalReview: null, edit: { id: "first", text: "unsaved" }, item: { id: "second", text: "other" }, onPause: () => { changed = true; }, onEditStart: () => { changed = true; }, setEdit: () => { changed = true; } };
  new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context))(); assert.equal(changed, false);
});

test("a queue edit does not overwrite a message changed elsewhere", () => {
  let button; function visit(node) { if (ts.isJsxElement(node) && node.children.some(child => child.getText(file).trim() === "Save edit")) button = node; ts.forEachChild(node, visit); } visit(file); assert.ok(button);
  const handler = button.openingElement.attributes.properties.find(attr => attr.name?.getText(file) === "onClick").initializer.expression.getText(file);
  const code = ts.transpileModule(`const target = ${handler};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let saved = false, next; const edit = { id: "id", text: "my revision", original: "original" };
  const context = { edit, item: { id: "id", text: "newer value" }, onEdit: () => { saved = true; return true; }, setEdit: value => { next = value; } };
  new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context))();
  assert.equal(saved, false); assert.equal(next.text, "my revision"); assert.match(next.error, /changed elsewhere/);
});

test("unavailable or claimed queued items retain a readable unsaved edit", () => {
  assert.match(source, /edit && \(!editedItem \|\| editedItem\.claimed\)/);
  assert.match(source, /aria-label="Unsaved queue edit" readOnly value=\{edit\.text\}/);
  assert.match(source, /Discard unsaved edit/);
});

test("claimed-item review action has an accessible name matching its visible label", () => {
  const review = readFileSync(new URL("../src/components/mind/queue-removal-review.tsx", import.meta.url), "utf8");
  assert.match(review, /item\.claimed \? `Review dismissal of queued message/);
  assert.match(review, /item\.claimed \? "Review dismiss" : "Review removal"/);
});
