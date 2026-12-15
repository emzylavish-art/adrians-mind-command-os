import assert from "node:assert/strict";
import test from "node:test";
import { emptyWorkspace } from "../workspace.ts";
import { analyzeWorkspaceFrontier, buildActivityTimeline, evaluateDecisionCouncil } from "./index.ts";

test("evaluateDecisionCouncil enforces constitutional veto and detects secret leaks", () => {
  const ws = emptyWorkspace();
  const blocked = evaluateDecisionCouncil({
    title: "Auto-buy cloud GPU reservation",
    description: "Purchase GPU credits without waiting",
    category: "procurement",
    reversible: false,
    hasTestsOrVerification: false,
  }, ws);
  assert.equal(blocked.verdict, "blocked_by_constitution");
  assert.equal(blocked.lenses.find((l) => l.lens === "security")?.verdict, "block");

  const leak = evaluateDecisionCouncil({
    title: "Save webhook config",
    description: "Use key sk-supersecret123456 directly",
    category: "workflow",
    reversible: true,
    hasTestsOrVerification: true,
  }, ws);
  assert.equal(leak.verdict, "blocked_by_constitution");
  assert.equal(leak.lenses.find((l) => l.lens === "security")?.score, 0);
  assert.ok(leak.tensions.length >= 1);
});

test("buildActivityTimeline groups causal chains, hides temporary chats, and computes cadence", () => {
  const ws = {
    ...emptyWorkspace(),
    chats: [
      {
        id: "c1", title: "Main", memory: "on" as const, temporary: false, autonomy: "ask" as const, projectId: null, retrievalLog: [],
        messages: [{ id: "m1", role: "user" as const, content: "Check run", at: "2026-12-15T10:00:00.000Z", executionId: "exec-9" }],
      },
      {
        id: "c-temp", title: "Secret", memory: "off" as const, temporary: true, autonomy: "ask" as const, projectId: null, retrievalLog: [],
        messages: [{ id: "m2", role: "user" as const, content: "hidden", at: "2026-12-15T11:00:00.000Z" }],
      },
    ],
    usage: [
      { id: "u1", chatId: "c1", at: "2026-12-15T10:01:00.000Z", model: "test", requestId: null, promptTokens: 20, completionTokens: 10, kind: "actual" as const, executionId: "exec-9" },
    ],
    recovery: [
      { id: "rec1", at: "2026-12-15T10:02:00.000Z", action: "save", target: "c1", message: "Bearer sk-abcdef123456 retry needed", state: "open" as const, chatId: "c1" },
    ],
  };

  const timeline = buildActivityTimeline(ws);
  assert.equal(timeline.excludedTemporaryChats, 1);
  assert.equal(timeline.totalMatched, 3);
  assert.equal(timeline.causalGroups[0]?.causalKey, "exec-9");
  assert.equal(timeline.causalGroups[0]?.count, 2);
  assert.equal(timeline.dailyCadence[0]?.day, "2026-12-15");
  assert.equal(timeline.dailyCadence[0]?.issueCount, 1);
  assert.equal(timeline.items.some((i) => i.detail.includes("sk-abcdef123456")), false);

  const snapshot = analyzeWorkspaceFrontier(ws, { now: "2026-12-15T12:00:00.000Z" });
  assert.equal(snapshot.mutatedLiveWorkspace, false);
  assert.equal(snapshot.engine, "deterministic-local-frontier-v1");
});
