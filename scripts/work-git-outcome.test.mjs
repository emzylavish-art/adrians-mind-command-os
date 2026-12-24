import { GitRecoveryRegistry } from "../src/components/mind/work-git-registry.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const file = ts.createSourceFile("build-workspace.tsx", readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function handler(name, context) {
  context.gitRecoveryRegistry ??= new GitRecoveryRegistry();
  context.ownerKey ??= "owner";
  context.projectId ??= null;
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === name) fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
}
for (const [name, arg] of [["readGit", true], ["commitGit", "fixture"], ["branchGit", "fixture"]]) test(`${name} does not claim success after a lost or unverified response`, async () => {
  for (const scenario of ["lost", "malformed", "error", "success"]) {
    let notice = "", report = { status: "stale" }, requests = 0;
    const context = {
      gitFlight: { current: false }, gitReviewRequired: { current: false }, setGitNeedsReview: () => {}, mounted: { current: true }, planOwner: { current: "owner" }, props: { ownerId: "owner" }, haltedRef: { current: false }, workScope: { current: { generation: 0 } },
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
  const html = renderToStaticMarkup(React.createElement(exports.GitReview, { report: null, busy: false, needsReview: false, onAcknowledge: noop, onRead: noop, onInit: noop, onCommit: noop, onBranch: noop, onOpen: noop }));
  assert.match(html, /Read Git only inspects/); assert.match(html, /Commit and branch controls make local changes/);
  assert.doesNotMatch(html, /Read-only local Git\. It does not commit/);
});

test("Git operations share a synchronous flight guard and respect emergency stop for mutations", async () => {
  let resolve; const deferred = new Promise(done => { resolve = done; });
  let calls = 0, requests = 0, notice = "";
  const context = { gitFlight: { current: false }, gitReviewRequired: { current: false }, setGitNeedsReview: () => {}, mounted: { current: true }, planOwner: { current: "owner" }, props: { ownerId: "owner" }, haltedRef: { current: false }, workScope: { current: { generation: 0 } },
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
    const context = { gitFlight: { current: false }, gitReviewRequired: { current: false }, setGitNeedsReview: () => {}, mounted: { current: true }, planOwner: { current: "owner" }, props: { ownerId: "owner" }, haltedRef: { current: false }, workScope: { current: { generation: 0 } },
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
    const context = { gitFlight: { current: false }, gitReviewRequired: { current: false }, setGitNeedsReview: () => {}, mounted: { current: scenario !== "unmounted" }, planOwner: { current: scenario === "owner" ? "other" : "owner" }, props: { ownerId: "owner" }, haltedRef: { current: false }, workScope: { current: { generation: 0 } },
      setFileRequests: () => {}, setFileNotice: () => {}, setGitReport: () => {}, fetch: () => { calls++; } };
    await handler("commitGit", context)("message"); await handler("branchGit", context)("branch"); await handler("readGit", context)(false);
    assert.equal(calls, 0);
  }
});

test("an unconfirmed Git mutation blocks new mutations while allowing inspection", async () => {
  for (const [name, arg] of [["readGit", true], ["commitGit", "message"], ["branchGit", "branch"]]) {
    let calls = 0, requests = 0, needsReview = false, notice = "";
    const review = { current: false };
    const context = { gitFlight: { current: false }, gitReviewRequired: review, setGitNeedsReview: value => { needsReview = value; }, mounted: { current: true }, planOwner: { current: "owner" }, props: { ownerId: "owner" }, haltedRef: { current: false }, workScope: { current: { generation: 0 } },
      setFileRequests: update => { requests = update(requests); }, setFileNotice: value => { notice = value; }, setGitReport: () => {}, fetch: async (_url, init) => { calls++; const body = JSON.parse(init.body); if (body.operation !== "git") throw Error("lost response"); return { ok: true, json: async () => ({ ok: true }) }; } };
    await handler(name, context)(arg); assert.equal(context.gitRecoveryRegistry.get("owner")?.phase, "review"); assert.equal(calls, 1);
    await handler("commitGit", context)("another"); await handler("branchGit", context)("another"); await handler("readGit", context)(true); assert.equal(calls, 1); assert.match(notice, /unconfirmed/);
    await handler("readGit", context)(false); assert.equal(calls, 2); assert.equal(context.gitRecoveryRegistry.get("owner")?.phase, "review", "reading does not itself acknowledge uncertainty"); assert.equal(requests, 0);
  }
  assert.match(file.text, /gitRecoveryRegistry\.acknowledge\(ownerKey, gitGate\.lease\)/);
  assert.match(file.text, /previous Git outcome remains unconfirmed/);
});

test("the Git review panel exposes the unconfirmed-outcome gate without disabling inspection", async () => {
  const { createRequire } = await import("node:module"); const require = createRequire(import.meta.url);
  const source = readFileSync(new URL("../src/components/mind/git-review.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {}; new Function("require", "exports", code)(require, exports);
  const React = require("react"), { renderToStaticMarkup } = require("react-dom/server"), noop = () => {};
  const html = renderToStaticMarkup(React.createElement(exports.GitReview, { report: null, busy: false, needsReview: true, onAcknowledge: noop, onRead: noop, onInit: noop, onCommit: noop, onBranch: noop, onOpen: noop }));
  assert.match(html, /I understand the Git outcome is unconfirmed/);
  assert.match(html, /<button type="button" class="[^"]*">Read Git/);
  assert.match(html, /<button type="button" disabled=""[^>]*>Start local Git/);
});

test("Git evidence wraps long paths and unbroken output within the review panel", async () => {
  const { createRequire } = await import("node:module"); const require = createRequire(import.meta.url);
  const source = readFileSync(new URL("../src/components/mind/git-review.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {}; new Function("require", "exports", code)(require, exports);
  const React = require("react"), { renderToStaticMarkup } = require("react-dom/server"), noop = () => {};
  const path = "x".repeat(300), report = { status: ` M ${path}`, diff: path, log: path, untracked: `?? ${path}` };
  const html = renderToStaticMarkup(React.createElement(exports.GitReview, { report, busy: false, needsReview: false, onAcknowledge: noop, onRead: noop, onInit: noop, onCommit: noop, onBranch: noop, onOpen: noop }));
  assert.match(html, /max-w-full break-all/); assert.equal((html.match(/\[overflow-wrap:anywhere\]/g) || []).length, 4);
  assert.ok(html.includes(path));
});

test("Git mutation ownership survives a remount and keeps late responses for review", async () => {
  for (const [name, arg] of [["readGit", true], ["commitGit", "message"], ["branchGit", "branch"]]) {
    let resolve, calls = 0;
    const pendingResponse = new Promise(done => { resolve = done; });
    const registry = new GitRecoveryRegistry();
    function view(owner = "owner") {
      let notice = "", requests = 0;
      const context = { gitRecoveryRegistry: registry, ownerKey: owner, projectId: "project", gitFlight: { current: false }, gitReviewRequired: { current: false }, setGitNeedsReview: () => {}, mounted: { current: true }, planOwner: { current: owner }, props: { ownerId: owner }, haltedRef: { current: false }, workScope: { current: { generation: 0 } }, setFileRequests: update => { requests = update(requests); }, setFileNotice: value => { notice = value; }, setGitReport: () => {}, fetch: () => { calls++; return pendingResponse; } };
      return { context, get notice() { return notice; } };
    }
    const original = view(), replacement = view();
    const pending = handler(name, original.context)(arg);
    assert.equal(registry.get("owner").phase, "pending");
    original.context.mounted.current = false;
    await handler("branchGit", replacement.context)("second");
    assert.equal(calls, 1); assert.match(replacement.notice, /pending or unconfirmed/);
    resolve({ ok: true, json: async () => ({ ok: true, notice: "reported success" }) }); await pending;
    assert.equal(registry.get("owner").phase, "review");
    assert.match(registry.get("owner").note, /Check Git history/);
    await handler("commitGit", replacement.context)("third"); assert.equal(calls, 1);
    assert.equal(registry.acknowledge("owner", registry.get("owner").lease), true);
  }
});

test("lost Git response retains an owner-scoped review without a commit message or branch name", async () => {
  const registry = new GitRecoveryRegistry(); let calls = 0;
  const context = { gitRecoveryRegistry: registry, ownerKey: "owner", projectId: "project", gitFlight: { current: false }, gitReviewRequired: { current: false }, setGitNeedsReview: () => {}, mounted: { current: true }, planOwner: { current: "owner" }, props: { ownerId: "owner" }, haltedRef: { current: false }, workScope: { current: { generation: 0 } }, setFileRequests: () => {}, setFileNotice: () => {}, setGitReport: () => {}, fetch: async () => { calls++; throw Error("lost"); } };
  await handler("commitGit", context)("private commit message");
  const record = registry.get("owner"); assert.equal(record.phase, "review"); assert.doesNotMatch(JSON.stringify(record), /private commit message/);
  assert.ok(registry.begin("other-owner", null, "git-init")); assert.equal(calls, 1);
});

test("Git recovery panel distinguishes pending requests from unconfirmed outcomes", async () => {
  const { createRequire } = await import("node:module"); const require = createRequire(import.meta.url);
  const source = readFileSync(new URL("../src/components/mind/work-git-recovery.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {}; new Function("require", "exports", code)(name => name === "./work-git-registry" ? { gitRecoveryRegistry: new GitRecoveryRegistry() } : require(name), exports);
  const React = require("react"), { renderToStaticMarkup } = require("react-dom/server");
  const record = { owner: "owner", lease: 1, project: "project", operation: "git-commit", phase: "pending", note: "Request pending" };
  const pending = renderToStaticMarkup(React.createElement(exports.WorkGitRecovery, { record, onAcknowledge: () => {} }));
  assert.match(pending, /Git mutation in progress/); assert.doesNotMatch(pending, /I checked; allow another/);
  const review = renderToStaticMarkup(React.createElement(exports.WorkGitRecovery, { record: { ...record, phase: "review", note: "Outcome unconfirmed" }, onAcknowledge: () => {} }));
  assert.match(review, /Earlier Git mutation needs review/); assert.match(review, /does not cancel or reconcile/); assert.match(review, /does not survive reload/);
});
