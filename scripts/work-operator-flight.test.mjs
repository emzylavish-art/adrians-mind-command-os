import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("build-workspace.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
test("an already-running Build task cannot trigger another operator request", async () => {
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "runBuild") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const [submitting, active] of [[true, false], [false, true]]) {
    let calls = 0;
    const context = { submittingBuild: { current: submitting }, active, setExecutionChoice: () => { throw Error("must not advance"); }, props: { operatorCommand: () => { calls++; } }, prompt: "task" };
    const run = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
    await run("saved"); assert.equal(calls, 0);
  }
});
