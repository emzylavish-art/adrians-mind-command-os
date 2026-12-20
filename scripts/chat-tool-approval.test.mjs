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
