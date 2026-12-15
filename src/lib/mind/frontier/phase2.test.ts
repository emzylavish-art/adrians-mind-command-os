import assert from "node:assert/strict";
import test from "node:test";
import { FLEET_TOOLS } from "../fleet.ts";
import { runAgentTurn } from "../orchestrator.ts";
import { emptyWorkspace } from "../workspace.ts";
import {
  analyzeWorkspaceFrontier,
  buildDecisionMemoryDraft,
  buildFrontierVoiceBrief,
  evaluateDecisionCouncil,
  generateWorkflowBlueprint,
} from "./index.ts";

test("generateWorkflowBlueprint emits only registered tools and vetoes consequential sends", () => {
  const ws = emptyWorkspace();
  const safe = generateWorkflowBlueprint("Every morning search my notes and research market news then summarize a brief", ws, {
    now: "2026-12-15T12:00:00.000Z",
  });
  assert.equal(safe.dryRunOnly, true);
  assert.equal(safe.intervalMinutes, 1440);
  assert.equal(safe.requiresApproval, false);
  for (const tool of safe.tools) assert.equal(FLEET_TOOLS.includes(tool), true);
  assert.equal(safe.council.verdict, "proceed");

  const outbound = generateWorkflowBlueprint("Daily inbox triage and send reply email out", ws, {
    now: "2026-12-15T12:00:00.000Z",
  });
  assert.equal(outbound.requiresApproval, true);
  assert.equal(outbound.council.verdict, "blocked_by_constitution");
  assert.equal(outbound.tools.includes("gmail_send"), true);
});

test("buildFrontierVoiceBrief redacts secrets and honors length cap without claiming playback", () => {
  const ws = {
    ...emptyWorkspace(),
    projects: [{
      id: "p1", name: "Core sk-supersecret999999", description: "", createdAt: "2026-12-01T00:00:00.000Z",
      tasks: [
        { id: "a", title: "A", status: "todo" as const, dependsOn: ["b"], updatedAt: "2026-12-01T00:00:00.000Z" },
        { id: "b", title: "B", status: "todo" as const, dependsOn: ["a"], updatedAt: "2026-12-01T00:00:00.000Z" },
      ],
    }],
  };
  const snap = analyzeWorkspaceFrontier(ws, { now: "2026-12-15T12:00:00.000Z" });
  const brief = buildFrontierVoiceBrief(snap, 420);
  assert.equal(brief.spoken, false);
  assert.equal(brief.text.includes("sk-supersecret999999"), false);
  assert.ok(brief.text.length <= 420);
});

test("buildDecisionMemoryDraft creates redacted institutional memory record", () => {
  const decision = evaluateDecisionCouncil({
    title: "Adopt hourly digest",
    description: "Safe read-only digest with tests",
    category: "schedule",
    reversible: true,
    hasTestsOrVerification: true,
  }, emptyWorkspace());
  const draft = buildDecisionMemoryDraft(decision, {
    now: "2026-12-15T12:00:00.000Z",
    ownerRationale: "Keep team aligned without sk-secretleak123456",
  });
  assert.equal(draft.source, "frontier-decision-council");
  assert.equal(draft.authority, "unreviewed");
  assert.equal(draft.text.includes("sk-secretleak123456"), false);
  assert.ok(draft.tags?.includes("decision"));
  assert.ok(draft.reviewAt?.startsWith("2027-01-14"));
});

test("runAgentTurn fails closed when confirmation grant timestamp is malformed (NaN)", () => {
  let ran = false;
  const out = runAgentTurn({
    userId: "u1",
    sessionId: "s1",
    text: "run notion check",
    modality: "chat",
    nowMs: Date.parse("2026-12-15T12:00:00.000Z"),
    toolId: "notion",
    tools: [{
      id: "notion", confirm: true, available: true, unavailableReason: "",
      run: () => { ran = true; return { ok: true, text: "ran" }; },
    }],
    confirm: { userId: "u1", sessionId: "s1", toolId: "notion", input: "run notion check", at: "not-a-timestamp" },
  });
  assert.equal(ran, false);
  assert.equal(out.status, "failed");
});
