import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
function parse(path) { return ts.createSourceFile(path, readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); }
function compile(expression, context) { const js = ts.transpileModule(`const target = ${expression};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText; return new Function(...Object.keys(context), `${js}; return target;`)(...Object.values(context)); }
const reviewFile = parse("src/components/mind/queue-removal-review.tsx");
let comparator;
function find(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "queueRemovalMatches") comparator = node; ts.forEachChild(node, find); }
find(reviewFile);
const queueRemovalMatches = compile(comparator.getText(reviewFile).replace(/^export /, ""), {});

test("review is bound to item content, dispatch identity and attachments, not derived hold display", () => {
  const item = { id: "one", text: "draft", claimed: false, paused: true, attachments: { images: [], file: { name: "a", text: "file" } } };
  assert.equal(queueRemovalMatches(item, { ...item, paused: false }), true);
  for (const changed of [{ ...item, text: "new" }, { ...item, claimed: true }, { ...item, planningOperation: "operation" }, { ...item, attachmentsUnavailable: true }, { ...item, attachments: { images: [], file: { name: "a", text: "changed" } } }, undefined]) assert.equal(queueRemovalMatches(item, changed), false);
});

test("each Chat and Work handler checks the current storage value before revoking or removing", () => {
  const files = [parse("src/components/mind/command-app.tsx"), parse("src/components/mind/build-workspace.tsx")]; const expressions = [];
  for (const file of files) { function visit(node) { if (ts.isJsxAttribute(node) && ["onRemove", "onDropCue"].includes(node.name.getText(file)) && node.initializer?.expression?.getText(file).includes("queueRemovalMatches")) expressions.push(node.initializer.expression.getText(file)); ts.forEachChild(node, visit); } visit(file); }
  assert.equal(expressions.length, 3);
  for (const expression of expressions) for (const changed of [false, true]) for (const saved of [false, true]) {
    const expected = { id: "one", text: "draft" }; let rows = [{ ...expected, text: changed ? "changed" : "draft" }], revoked = false;
    const setQueue = update => { const next = update(rows); if (saved) rows = next; return saved; };
    const run = compile(expression, { queueRemovalMatches, readCue: value => value, dropCued: (value, id) => value.filter(row => row.id !== id), cueRef: { current: { delete: () => { revoked = true; } } }, revokePlanApproval: () => { revoked = true; }, setQueuedDrafts: setQueue, setQueuedTasks: setQueue });
    assert.equal(run(expected), !changed && saved); assert.equal(revoked, !changed); assert.equal(rows.length, !changed && saved ? 0 : 1);
  }
});

test("review explicitly distinguishes dismissing a notice from canceling work and guards changed items", () => {
  assert.match(reviewFile.text, /does not cancel or verify a dispatched request/);
  assert.match(reviewFile.text, /disabled=\{stale \|\| editing\}/);
  assert.match(reviewFile.text, /image content is not previewed here/);
  const queue = parse("src/components/mind/composer-queue.tsx").text;
  assert.match(queue, /Cancel the removal review before closing/);
  assert.match(queue, /!items\.some\(item => item\.id === removalReview\)/);
});

test("Chat and Work reviews remount when their queue scope changes", () => {
  const chat = parse("src/components/mind/chat-pane.tsx").text;
  const work = parse("src/components/mind/build-workspace.tsx").text;
  assert.match(chat, /<ComposerQueue scopeToken=\{JSON\.stringify\(\[active\?\.id, active\?\.temporary\]\)\}/);
  assert.match(parse("src/components/mind/composer-queue.tsx").text, /<QueueRemovalReview key=\{JSON\.stringify\(\[scopeToken, item\.id\]\)\}/);
  assert.match(work, /<ComposerQueue scopeToken=\{JSON\.stringify\(\[props\.ownerId, projectId\]\)\}/);
});
