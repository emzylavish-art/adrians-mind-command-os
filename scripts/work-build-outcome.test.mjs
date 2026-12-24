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

test("hosted response with execution evidence remains unconfirmed and survives recovery", async () => {
  const { buildResultHandoff } = await import("../src/lib/mind/kimi/build-review.ts");
  const { parseBuildResult, serializeBuildResult, canReturnBuildResult } = await import("../src/lib/mind/kimi/build-result.ts");
  const { workTaskStatus, buildHandoffCompleted, directBuildTurnCompleted } = await import("../src/components/mind/work-task-status.ts");
  let branch; function visit(node) { if (ts.isIfStatement(node) && node.expression.getText(file) === "data.executed || data.toolReceipts?.length || data.filesChanged?.length") branch = node; ts.forEachChild(node, visit); } visit(file); assert.ok(branch);
  const code = ts.transpileModule(`function target() { ${branch.getText(file)} }`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const [ok, error] of [[true, undefined], [false, "Worker response failed"], [undefined, "Transport outcome unknown"]]) {
    let job, notice = "", handoff = "", receipt;
    const data = { ok, error, executed: true, filesChanged: [{ path: "a.ts", before: "old", after: "new" }], output: "partial output", operationId: "operation" };
    const ctx = { data, response: { ok: true }, directBuildTurnCompleted, setBuildReceipt: v => { receipt = v; }, setSessionId: () => {}, sessionStorage: { setItem() {}, getItem: () => "return" }, localStorage: { removeItem() {} }, liveKey: "live", lastJobKey: "last", ownerKey: "owner", setLastDiff: () => {}, setNotice: v => { notice = v; }, mode: "default", buildResultHandoff, projectId: null, runSource: undefined, props: { onResult: v => { handoff = v; } }, setJob: v => { job = v; }, setResultSource: () => {}, setPanel: () => {}, setBand: () => {} };
    new Function(...Object.keys(ctx), `${code};return target;`)(...Object.values(ctx))();
    assert.equal(job.status, "unconfirmed"); assert.match(notice, /outcome is unconfirmed/); assert.match(notice, /Check session history before retrying/); assert.match(handoff, /outcome is unconfirmed/); assert.match(handoff, /partial output/); assert.doesNotMatch(handoff, /request completed|did not complete according/);
    const recovered = parseBuildResult(serializeBuildResult({ owner: "owner", job, receipt }), "owner");
    assert.equal(recovered.job.status, "unconfirmed"); assert.equal(recovered.job.output, "partial output"); assert.equal(buildHandoffCompleted(recovered.job.status), undefined); assert.match(workTaskStatus(recovered.job.status).label, /unconfirmed/); assert.equal(canReturnBuildResult(recovered.job, { runtime: "hosted", runId: "a".repeat(32), chatId: "chat" }), false);
  }
  let completedJob, completedHandoff = "";
  const data = { ok: true, executed: true, requestDispatched: true, sessionId: "session", operationId: "operation", mode: "default", processAlive: true, output: "answer", outputComplete: true, toolReceipts: [], filesChanged: [], verification: { implementation: "unverified", checks: [] } };
  const ctx = { data, response: { ok: true }, directBuildTurnCompleted, setBuildReceipt: () => {}, setSessionId: () => {}, sessionStorage: { setItem() {}, getItem: () => "return" }, localStorage: { removeItem() {} }, liveKey: "live", lastJobKey: "last", ownerKey: "owner", setLastDiff: () => {}, setNotice: () => {}, mode: "default", buildResultHandoff, projectId: null, runSource: undefined, props: { onResult: v => { completedHandoff = v; } }, setJob: v => { completedJob = v; }, setResultSource: () => {}, setPanel: () => {}, setBand: () => {} };
  new Function(...Object.keys(ctx), `${code};return target;`)(...Object.values(ctx))();
  assert.equal(completedJob.status, "done"); assert.match(completedHandoff, /request completed/); assert.match(completedHandoff, /implementation verification remains pending/);
  assert.equal(parseBuildResult(serializeBuildResult({ owner: "owner", job: completedJob, receipt: data }), "owner").job.status, "done");
});
