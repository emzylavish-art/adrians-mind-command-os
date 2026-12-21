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
