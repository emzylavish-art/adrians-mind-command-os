import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8");

test("denying a local tool approval closes the timeline and retains the request", async () => {
  const ts = await import("typescript");
  const file = ts.createSourceFile("command-app.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "settleIntent") fn = node;
    if (!fn) ts.forEachChild(node, visit);
  }
  visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const chat = { id: "chat-1" }, events = [], recorded = [];
  let pending, runCalls = 0;
  const context = {
    interpretCommand: () => ({ kind: "local", tool: "run_due_schedules" }), commandMode: "ask",
    draftOwner: "owner", setToolActivityScope: () => {}, setToolTimeline: () => {}, setError: () => {},
    runAgentTurn: () => { runCalls++; return { status: "awaiting_confirmation", text: "Nothing ran.", confirm: { toolId: "run_due_schedules" } }; },
    agentTools: () => [], observeToolEvent: (event) => events.push(event), setPending: (value) => { pending = value; },
    turnOwner: { current: "owner" }, wsRef: { current: { chats: [chat] } },
    currentVoiceScope: { current: JSON.stringify(["owner", "chat", chat.id]) },
    recordToolTurn: (...args) => recorded.push(args),
  };
  const settle = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
  assert.equal(settle(chat, "run due schedules", { agents: [] }), true);
  assert.equal(runCalls, 1);
  pending.cancel();
  assert.equal(runCalls, 1, "denial must not run the tool a second time");
  assert.equal(events[0].status, "cancelled");
  assert.match(events[0].text, /Nothing ran/);
  assert.equal(recorded[0][1], "run due schedules");
  assert.match(recorded[0][2], /Approval was not granted/);
  context.turnOwner.current = "another-owner";
  pending.cancel();
  assert.equal(recorded.length, 1, "a stale owner must not receive the prior request");
});

test("approval claims are single-use across confirm, deny, dismissal and same-frame halt", async () => {
  const ts = await import("typescript");
  const file = ts.createSourceFile("command-app.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn, deny, dismiss;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "confirmPending") fn = node;
    if (ts.isJsxOpeningElement(node) && node.tagName.getText(file) === "Overlay" && node.getText(file).includes('approval-required-title')) dismiss = node.attributes.properties.find(a => a.name?.getText(file) === "onDismiss")?.initializer?.expression;
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(file) === "button" && node.children.some(c => ts.isJsxText(c) && c.getText(file).trim() === "Deny")) deny = node.openingElement.attributes.properties.find(a => a.name?.getText(file) === "onClick")?.initializer?.expression;
    ts.forEachChild(node, visit);
  }
  visit(file); assert.ok(fn); assert.ok(deny); assert.ok(dismiss);
  const compile = (node, context) => { const code = ts.transpileModule(`const target = ${node.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText; return new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context)); };
  for (const order of [["confirm", "confirm"], ["deny", "confirm"], ["dismiss", "confirm"], ["confirm", "deny"]]) {
    const calls = [], pending = { id: "x", kind: "tool", run: () => calls.push("run"), cancel: () => calls.push("cancel") }, claim = { current: { claimedApprovals: new WeakSet() } };
    const context = { pending, sessionCallbacksRef: claim, decide: () => ({ decision: "allow" }), active: null, autonomy: "ask", wsRef: { current: { halted: false } }, approvalTokenFor: () => "token", setError: () => {}, setPending: () => {} };
    const handlers = { confirm: compile(fn, context), deny: compile(deny, context), dismiss: compile(dismiss, context) };
    for (const action of order) handlers[action](); assert.deepEqual(calls, [order[0] === "confirm" ? "run" : "cancel"]);
  }
  const calls = [], pending = { id: "x", kind: "tool", run: () => calls.push("run"), cancel: () => calls.push("cancel") };
  const context = { pending, sessionCallbacksRef: { current: { claimedApprovals: new WeakSet() } }, decide: ({ halted }) => halted ? { decision: "deny", reason: "stopped" } : { decision: "allow" }, active: null, autonomy: "ask", wsRef: { current: { halted: true } }, approvalTokenFor: () => "token", setError: () => {}, setPending: () => {} };
  compile(fn, context)(); assert.deepEqual(calls, ["cancel"]);
});

test("the local schedule tool reports a check request, not an unobserved queue result", async () => {
  const ts = await import("typescript"); const file = ts.createSourceFile("command-app.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let fn;
  function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "agentTools") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = { workspaceForChat: ws => ws, notion: null };
  const tools = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context))({ schedules: [] }, { id: "chat" });
  const tool = tools.find(value => value.id === "run_due_schedules"); assert.equal(tool.confirm, true);
  const result = tool.run(); assert.equal(result.ok, true); assert.match(result.text, /check was requested/); assert.match(result.text, /may or may not be queued/); assert.doesNotMatch(result.text, /were queued/);
});

test("unavailable local tool messages do not infer provider or connection configuration", async () => {
  const ts = await import("typescript"); const file = ts.createSourceFile("command-app.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let fn;
  function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "agentTools") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const notion of [null, { state: "disconnected" }, { state: "connected" }]) {
    const tools = new Function("workspaceForChat", "notion", `${code}; return target;`)(ws => ws, notion)({ schedules: [] }, { id: "chat" });
    const n = tools.find(item => item.id === "notion"), voice = tools.find(item => item.id === "realtime_voice");
    assert.equal(n.available, notion?.state === "connected"); assert.match(n.unavailableReason, /access is not confirmed/); assert.match(n.unavailableReason, /Nothing was searched/);
    assert.equal(voice.available, false); assert.match(voice.unavailableReason, /not available through this tool/); assert.match(voice.unavailableReason, /Nothing was spoken/); assert.doesNotMatch(voice.unavailableReason, /provider.*configured/);
  }
});
