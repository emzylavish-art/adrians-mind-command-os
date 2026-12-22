import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const file = ts.createSourceFile("build-workspace.tsx", readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function handler(name, context) {
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === name) fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
}
for (const [name, arg] of [["readGit", true], ["commitGit", "fixture"], ["branchGit", "fixture"]]) test(`${name} does not claim success after a lost or unverified response`, async () => {
  for (const scenario of ["lost", "malformed", "error", "success"]) {
    let notice = "", report = { status: "stale" }, requests = 0;
    const context = {
      setFileRequests: update => { requests = update(requests); }, setFileNotice: value => { notice = value; }, setGitReport: value => { report = value; },
      fetch: async () => {
        if (scenario === "lost") throw Error("connection lost");
        return { ok: scenario !== "error", json: async () => scenario === "malformed" ? {} : scenario === "error" ? { ok: false, error: "Server detail." } : { ok: true, notice: "Fixture success." } };
      },
    };
    await handler(name, context)(arg);
    assert.equal(requests, 0);
    if (scenario === "success") { assert.equal(notice, "Fixture success."); assert.equal(report.ok, true); }
    else {
      assert.equal(report, null, "old status must not appear current after an unverified response");
      assert.match(notice, /unconfirmed|could not be verified/i);
      assert.doesNotMatch(notice, /Local (commit|branch) finished/);
      if (scenario === "error") assert.match(notice, /Server detail/);
      if (name !== "readGit") assert.match(notice, /before retrying/);
    }
  }
});

test("Git review describes read-only inspection separately from local mutations", async () => {
  const { createRequire } = await import("node:module"); const require = createRequire(import.meta.url);
  const source = readFileSync(new URL("../src/components/mind/git-review.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {}; new Function("require", "exports", compiled)(require, exports);
  const React = require("react"), { renderToStaticMarkup } = require("react-dom/server"), noop = () => {};
  const html = renderToStaticMarkup(React.createElement(exports.GitReview, { report: null, busy: false, onRead: noop, onInit: noop, onCommit: noop, onBranch: noop, onOpen: noop }));
  assert.match(html, /Read Git only inspects/); assert.match(html, /Commit and branch controls make local changes/);
  assert.doesNotMatch(html, /Read-only local Git\. It does not commit/);
});
