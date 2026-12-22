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
      gitFlight: { current: false }, mounted: { current: true }, planOwner: { current: "owner" }, props: { ownerId: "owner" }, haltedRef: { current: false }, workScope: { current: { generation: 0 } },
      setFileRequests: update => { requests = update(requests); }, setFileNotice: value => { notice = value; }, setGitReport: value => { report = value; },
      fetch: async () => {
        if (scenario === "lost") throw Error("connection lost");
        return { ok: scenario !== "error", json: async () => scenario === "malformed" ? {} : scenario === "error" ? { ok: false, error: "Server detail." } : { ok: true, notice: "Fixture success." } };
      },
    };
    await handler(name, context)(arg);
    assert.equal(requests, 0);
    if (scenario === "success") { assert.equal(notice, "Fixture success."); assert.equal(report.report.ok, true); assert.equal(report.generation, 0); }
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

test("Git operations share a synchronous flight guard and respect emergency stop for mutations", async () => {
  let resolve; const deferred = new Promise(done => { resolve = done; });
  let calls = 0, requests = 0, notice = "";
  const context = { gitFlight: { current: false }, mounted: { current: true }, planOwner: { current: "owner" }, props: { ownerId: "owner" }, haltedRef: { current: false }, workScope: { current: { generation: 0 } },
    setFileRequests: update => { requests = update(requests); }, setFileNotice: value => { notice = value; }, setGitReport: () => {}, fetch: () => { calls++; return deferred; } };
  const commit = handler("commitGit", context), branch = handler("branchGit", context), read = handler("readGit", context);
  const pending = commit("message"); await branch("other"); await read(true); assert.equal(calls, 1);
  resolve({ ok: true, json: async () => ({ ok: true }) }); await pending; assert.equal(requests, 0);
  context.haltedRef.current = true; await commit("message"); assert.match(notice, /Emergency stop/); await branch("other"); await read(true); assert.equal(calls, 1);
  await read(false); assert.equal(calls, 2, "read-only inspection remains available while halted");
});

test("Git responses remain scoped to the original Work project even after switching away and back", async () => {
  for (const [name, arg] of [["readGit", false], ["readGit", true], ["commitGit", "message"], ["branchGit", "branch"]]) {
    let resolve; const deferred = new Promise(done => { resolve = done; }); let requests = 0, notice = "", report = { stale: true };
    const context = { gitFlight: { current: false }, mounted: { current: true }, planOwner: { current: "owner" }, props: { ownerId: "owner" }, haltedRef: { current: false }, workScope: { current: { generation: 0 } },
      setFileRequests: update => { requests = update(requests); }, setFileNotice: value => { notice = value; }, setGitReport: value => { report = value; }, fetch: () => deferred };
    const pending = handler(name, context)(arg); context.workScope.current.generation = 2;
    resolve({ ok: true, json: async () => ({ ok: true, status: "old project status" }) }); await pending;
    assert.equal(report, null); assert.equal(requests, 0); assert.equal(context.gitFlight.current, false);
    assert.match(notice, name === "readGit" && !arg ? /No status was shown/ : /outcome is unconfirmed/);
  }
  assert.match(file.text, /gitReport\?\.generation === workScope\.current\.generation \? gitReport\.report : null/);
});

test("Git handlers do not dispatch for a stale owner or unmounted workspace", async () => {
  for (const scenario of ["owner", "unmounted"]) {
    let calls = 0;
    const context = { gitFlight: { current: false }, mounted: { current: scenario !== "unmounted" }, planOwner: { current: scenario === "owner" ? "other" : "owner" }, props: { ownerId: "owner" }, haltedRef: { current: false }, workScope: { current: { generation: 0 } },
      setFileRequests: () => {}, setFileNotice: () => {}, setGitReport: () => {}, fetch: () => { calls++; } };
    await handler("commitGit", context)("message"); await handler("branchGit", context)("branch"); await handler("readGit", context)(false);
    assert.equal(calls, 0);
  }
});
