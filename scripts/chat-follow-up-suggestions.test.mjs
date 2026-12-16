import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/components/mind/chat-pane.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("chat-pane.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let component;
function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "FollowUpSuggestions") component = node; if (!component) ts.forEachChild(node, visit); }
visit(file);
assert.ok(component);
const code = ts.transpileModule(`export ${component.getText(file)}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
const exports = {};
new Function("require", "exports", code)(require, exports);
const { FollowUpSuggestions } = exports;

test("follow-up suggestions preserve an existing draft and remain usable when empty", () => {
  for (const draft of ["My unfinished request", " "]) {
    const picked = [];
    const row = FollowUpSuggestions({ draft, allowImage: true, onPick: value => picked.push(value) });
    const [buttons, notice] = row.props.children;
    assert.equal(row.props.tabIndex, 0, "disabled, scrollable suggestions stay keyboard accessible");
    assert.equal(buttons.length, 3);
    for (const button of buttons) {
      assert.equal(button.props.disabled, true);
      button.props.onClick();
    }
    assert.deepEqual(picked, []);
    assert.match(notice.props.children, /Clear your draft/);
  }
  const picked = [];
  const row = FollowUpSuggestions({ draft: "", allowImage: false, onPick: value => picked.push(value) });
  const [buttons, notice] = row.props.children;
  assert.equal(buttons.length, 2);
  assert.equal(notice, false);
  assert.equal(buttons[0].props.disabled, false);
  buttons[0].props.onClick();
  assert.deepEqual(picked, ["Go deeper on that"]);
});
