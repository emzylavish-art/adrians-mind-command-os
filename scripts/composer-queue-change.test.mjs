import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
function parse(path) { return ts.createSourceFile(path, readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); }
function handlerFor(file, predicate) {
  let found; function visit(node) { if (ts.isJsxElement(node) && predicate(node)) found = node; ts.forEachChild(node, visit); } visit(file);
  assert.ok(found); const attribute = found.openingElement.attributes.properties.find(attr => attr.name?.getText(file) === "onClick"); assert.ok(attribute?.initializer?.expression); return attribute.initializer.expression.getText(file);
}
function compile(expression, context) {
  const js = ts.transpileModule(`const target = ${expression};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(context), `${js}; return target;`)(...Object.values(context));
}

test("queue removal and reordering report storage failure without closing the dialog", () => {
  const file = parse("src/components/mind/composer-queue.tsx");
  for (const label of ["Remove queued message", "Move queued message"]) {
    const expression = handlerFor(file, node => node.openingElement.attributes.properties.some(attr => attr.name?.getText(file) === "aria-label" && attr.initializer?.getText(file).includes(label)));
    for (const saved of [false, true]) {
      let error = "previous";
      const run = compile(expression, { item: { id: "entry" }, onRemove: () => saved, onMove: () => saved, setChangeError: value => { error = value; } });
      run(); assert.equal(error, saved ? null : "entry");
    }
  }
  assert.match(file.text, /role="alert" className="queue-description">The queue change could not be saved/);
});

test("Chat and Home revoke automatic dispatch even when queue removal fails", () => {
  const file = parse("src/components/mind/command-app.tsx");
  const expressions = [];
  function visit(node) {
    if (ts.isJsxAttribute(node) && ["onRemove", "onDropCue"].includes(node.name.getText(file)) && node.initializer?.expression?.getText(file).includes("cueRef.current.delete")) expressions.push(node.initializer.expression.getText(file));
    ts.forEachChild(node, visit);
  }
  visit(file); assert.equal(expressions.length, 2);
  for (const expression of expressions) for (const saved of [false, true]) {
    let deleted = false;
    const run = compile(expression, { setQueuedDrafts: () => saved, cueRef: { current: { delete: id => { assert.equal(id, "entry"); deleted = true; } } } });
    assert.equal(run("entry"), saved); assert.equal(deleted, true);
  }
});
