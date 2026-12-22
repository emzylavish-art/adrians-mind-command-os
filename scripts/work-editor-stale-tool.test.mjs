import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/components/mind/code-ide.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("code-ide.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let fn, scope;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === "runTool") fn = node;
  if (ts.isVariableDeclaration(node) && node.name.getText(file) === "toolScope") scope = node.initializer;
  ts.forEachChild(node, visit);
}
visit(file); assert.ok(fn); assert.ok(scope);
const js = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const scopeJs = ts.transpileModule(`const target = (props) => ${scope.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const getScope = new Function(`${scopeJs}; return target;`)();

test("editor tool scope distinguishes owner, project, file and workspace", () => {
  const props = { ownerId: "a", projectId: "p", selectedId: "file", selected: "src/a.ts", bufferSource: { workspace: "hosted", cwd: "/repo", revision: "v1" } };
  const original = getScope(props);
  for (const next of [{ ...props, ownerId: "b" }, { ...props, projectId: "other" }, { ...props, selected: "src/b.ts" }, { ...props, bufferSource: { ...props.bufferSource, cwd: "/other" } }, { ...props, bufferSource: { ...props.bufferSource, workspace: "paired" } }, { ...props, bufferSource: { ...props.bufferSource, revision: "v2" } }]) assert.notEqual(getScope(next), original);
});

test("late editor results cannot cross a scope change or breakpoint edit", async () => {
  for (const scenario of ["scope", "breakpoint", "valid"]) {
    let resolve; const response = new Promise(r => { resolve = r; });
    let debug = "", notice = "", busy = false;
    const initial = { scope: "owner-project-file", text: "first\nsecond", cursor: 2, breakLine: 3 };
    const selection = { current: { ...initial } }, toolAttempt = { current: null };
    const context = { props: { selected: "src/file.js", selectedId: "id", text: initial.text, busy: false, ownerId: "owner", projectId: "project", bufferSource: { workspace: "hosted" } }, toolScope: initial.scope, cursor: initial.cursor, breakLine: initial.breakLine, selection, toolAttempt, debugAllowed: true, setToolBusy: value => { busy = value; }, setToolNotice: value => { notice = value; }, setCompletions: () => {}, setDebugText: value => { debug = value; }, fetch: () => response };
    const runTool = new Function(...Object.keys(context), `${js}; return target;`)(...Object.values(context));
    const pending = runTool("debug");
    if (scenario === "scope") selection.current = { ...initial, scope: "different-owner-or-project" };
    if (scenario === "breakpoint") selection.current = { ...initial, breakLine: 9 };
    resolve({ ok: true, json: async () => ({ ok: true, pausedLine: 3, locals: [] }) });
    await pending; assert.equal(busy, false);
    if (scenario === "valid") assert.equal(debug, "Breakpoint reported at line 3. Current debugger session status is unconfirmed.");
    else { assert.equal(debug, ""); if (scenario === "breakpoint") assert.match(notice, /breakpoint changed/); }
  }
});

test("completion from a previous workspace is withheld even when file text and cursor match", async () => {
  let resolve; const response = new Promise(r => { resolve = r; }); let completions = [];
  const selected = { scope: "workspace-a", text: "const alpha", cursor: 5, breakLine: 1 };
  const selection = { current: { ...selected } };
  const context = { props: { selected: "src/file.ts", selectedId: "same-id", text: selected.text, busy: false, ownerId: "owner", projectId: "project", bufferSource: { workspace: "hosted" } }, toolScope: selected.scope, cursor: selected.cursor, breakLine: selected.breakLine, selection, toolAttempt: { current: null }, debugAllowed: false, setToolBusy: () => {}, setToolNotice: () => {}, setCompletions: value => { completions = value; }, setDebugText: () => {}, fetch: () => response };
  const runTool = new Function(...Object.keys(context), `${js}; return target;`)(...Object.values(context));
  const pending = runTool("complete"); selection.current = { ...selected, scope: "workspace-b" };
  resolve({ ok: true, json: async () => ({ ok: true, completions: ["secret-from-old-workspace"] }) });
  await pending; assert.deepEqual(completions, []);
});
