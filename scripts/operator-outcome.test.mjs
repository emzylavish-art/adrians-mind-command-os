import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/components/mind/eve-control.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("eve-control.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "runTool") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

test("failed operator responses do not encourage a blind retry of a possibly dispatched write", async () => {
  for (const kind of ["github", "connected"]) {
    let writeCalls = 0;
    const context = {
      options: { owner: "owner", github: async () => { throw Error("connection lost"); } },
      live: { current: { owner: "owner", halted: false } },
      listCustomConnectionsFn: async () => ({ connections: [] }),
      selectConnectedTool: () => ({ ok: true, row: { id: "fixture", kind: "http", revision: "v1" }, operation: { name: "update", compatible: true }, readOnly: false }),
      callCustomConnectionFn: async () => { writeCalls++; throw Error("response lost"); },
    };
    const run = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
    const result = await run(kind === "github" ? { kind, text: "read" } : { kind, confirmed: true, args: {} });
    assert.match(result, /outcome may be unknown/);
    assert.match(result, /activity before retrying/);
    if (kind === "connected") assert.equal(writeCalls, 1);
  }
});
