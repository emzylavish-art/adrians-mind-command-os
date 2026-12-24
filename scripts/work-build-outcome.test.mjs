import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("build-workspace.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
test("an unconfirmed Build response preserves error detail and warns before retrying", () => {
  let call;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(file) === "setNotice" && node.getText(file).includes("The task outcome could not be confirmed")) call = node;
    if (!call) ts.forEachChild(node, visit);
  }
  visit(file); assert.ok(call);
  const code = ts.transpileModule(call.getText(file), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const error of [undefined, "Worker response unavailable."]) {
    let notice = "";
    new Function("data", "setNotice", code)({ error }, value => { notice = value; });
    if (error) assert.ok(notice.includes(error));
    assert.match(notice, /outcome could not be confirmed/);
    assert.match(notice, /Check session history before retrying/);
    assert.doesNotMatch(notice, /not.*queued/);
  }
});

test("actual Intelligence handoff preserves pending and unconfirmed Build status", async () => {
  const { buildHandoffCompleted } = await import("../src/components/mind/work-task-status.ts");
  const { buildResultHandoff } = await import("../src/lib/mind/kimi/build-review.ts");
  let button; function visit(node) { if (ts.isJsxElement(node) && node.openingElement.tagName.getText(file) === "button" && node.children.some(child => ts.isJsxText(child) && child.getText(file).trim() === "Save result in Intelligence")) button = node; ts.forEachChild(node, visit); } visit(file); assert.ok(button);
  const handler = button.openingElement.attributes.properties.find(attr => attr.name?.getText(file) === "onClick")?.initializer?.expression; assert.ok(handler);
  const js = ts.transpileModule(`const target = ${handler.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const [status, expected] of [[undefined, /outcome is unconfirmed/], ["queued", /outcome is unconfirmed/], ["running", /outcome is unconfirmed/], ["cancel_requested", /outcome is unconfirmed/], ["timeout", /outcome is unconfirmed/], ["done", /request completed/], ["error", /did not complete according to the last report/]]) {
    let saved = ""; const ctx = { props: { onResult: value => { saved = value; } }, buildReceipt: null, lastDiff: null, job: status ? { status, output: "captured" } : null, notice: "fixture notice", prompt: "fixture draft not output", buildResultHandoff, buildHandoffCompleted };
    new Function(...Object.keys(ctx), `${js}; return target;`)(...Object.values(ctx))(); assert.match(saved, expected); assert.doesNotMatch(saved, /fixture draft not output|fixture notice/); if (!status) assert.match(saved, /No textual output was returned/);
  }
});
