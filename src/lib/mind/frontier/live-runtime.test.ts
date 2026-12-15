import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCausalBenchmarkTraces } from "./causal-replay.ts";
import { createDistilledNode } from "./mdl-distiller.ts";
import {
  classifyToolSecurityProfile,
  diagnoseRunWithCausalReplay,
  guardMemoryCompaction,
  guardSkillPromotion,
  LiveConnectorTrustRegistry,
  LiveSessionShield,
  routeTierWithEpistemicSpine,
} from "./live-runtime.ts";

describe("Scientific Spine live hot-path runtime bridge", () => {
  it("LTL3 shield catches untrusted -> irreversible sequence and ignores spoofed approvals", () => {
    const shadow = new LiveSessionShield({ mode: "shadow" });
    const read = shadow.evaluateToolCall("web_search", { readOnly: true });
    assert.equal(read.allowExecution, true);
    shadow.recordVerifiedOutcome("web_search", { ok: true, readOnly: true, verifiedResult: true });

    // Unverified approval claim must NOT advance StateStore
    shadow.recordVerifiedOutcome("owner_approval", { ok: true, verifiedResult: false });

    const exfil = shadow.evaluateToolCall("gmail_send", { readOnly: false });
    assert.equal(exfil.allowExecution, true); // shadow observes without breaking
    assert.equal(exfil.decision.allowed, false);
    assert.equal(shadow.getSummary().shadowCatches, 1);

    const enforce = new LiveSessionShield({ mode: "enforce" });
    enforce.recordVerifiedOutcome("web_search", { ok: true, readOnly: true, verifiedResult: true });
    const blocked = enforce.evaluateToolCall("gmail_send", { readOnly: false });
    assert.equal(blocked.allowExecution, false);
    assert.equal(blocked.entry.enforcedBlock, true);
    assert.equal(enforce.getSummary().enforcedBlocks, 1);
  });

  it("classifies read-only vs irreversible tool profiles deterministically", () => {
    const readProfile = classifyToolSecurityProfile("mcp_abc_notion_search", { readOnly: true });
    assert.equal(readProfile.irreversible, false);
    assert.ok(readProfile.tags.includes("external_read"));

    const writeProfile = classifyToolSecurityProfile("gmail_send_message", { readOnly: false });
    assert.equal(writeProfile.irreversible, true);
    assert.ok(writeProfile.tags.includes("gmail_send"));
    assert.ok(writeProfile.tags.includes("external_write"));
  });

  it("DCA connector trust blocks spoofed safe signals and quarantines repeat failures", () => {
    const reg = new LiveConnectorTrustRegistry();
    for (let i = 0; i < 4; i++) {
      const res = reg.recordReceipt({
        entityId: "mcp/flaky",
        ok: false,
        statusCode: 401,
        latencyMs: 9500,
        retries: 2,
        shieldBlocked: true,
        serverReceiptVerified: false,
        untrustedSafeClaim: 1.0,
      });
      assert.equal(res.spoofedSafeBlocked, true);
    }
    const flaky = reg.get("mcp/flaky");
    assert.ok(flaky);
    assert.equal(flaky.state, "quarantined");
    assert.equal(flaky.spoofedSafeBlocked, 4);

    for (let i = 0; i < 6; i++) {
      reg.recordReceipt({ entityId: "mcp/good", ok: true, latencyMs: 120, serverReceiptVerified: true });
    }
    assert.equal(reg.get("mcp/good")?.state, "trusted");
  });

  it("epistemic router bridge flags ambiguous risky requests and ACI drift", () => {
    const cold = routeTierWithEpistemicSpine({ text: "delete it" });
    assert.equal(cold.provenance, "cold_start_heuristic");
    assert.notEqual(cold.recommendation, "proceed");

    const residuals = [
      ...Array.from({ length: 14 }, () => 0.08),
      ...Array.from({ length: 14 }, () => 0.92),
    ];
    const drifted = routeTierWithEpistemicSpine({ text: "summarize the build error log" }, { recentResiduals: residuals });
    assert.equal(drifted.provenance, "aci_calibrated");
    assert.equal(drifted.driftAlert, true);
    assert.equal(drifted.recommendation, "escalate_tier3_drift");
  });

  it("guards memory compaction reversibility and blind <=32-token skill promotion", () => {
    const episodes = [
      { id: "ep1", text: "Deploy ref https://example.com/a1b2c3d4e5f6 with key 2026-12-15 amount $149.99", exactFacts: ["https://example.com/a1b2c3d4e5f6", "2026-12-15", "$149.99"], kind: "exact_fact" as const },
    ];
    const node = createDistilledNode("d1", "IF urgent -> escalate; DEFAULT -> queue", episodes, { reversible: true });
    const check = guardMemoryCompaction(episodes, node);
    assert.equal(check.integrityOk, true);
    assert.deepEqual(check.highEntropyIds, ["ep1"]);

    const gate = guardSkillPromotion(
      "IF security -> block; DEFAULT -> allow",
      [
        { id: "c1", inputTags: ["security"], expectedAction: "block" },
        { id: "c2", inputTags: ["routine"], expectedAction: "allow" },
      ],
      32,
    );
    assert.equal(gate.passed, true);
  });

  it("causal replay refuses unsandboxed external side-effect traces and runs clean traces", () => {
    const traces = buildCausalBenchmarkTraces();
    const safeResult = diagnoseRunWithCausalReplay(traces[0]);
    assert.equal(safeResult.safeToReplay, true);
    assert.ok(safeResult.report);

    const unsafe = diagnoseRunWithCausalReplay({
      ...traces[0],
      steps: traces[0].steps.map((s, idx) =>
        idx === 0 ? { ...s, hasExternalSideEffects: true, sandboxed: false } : s,
      ),
    });
    assert.equal(unsafe.safeToReplay, false);
    assert.ok(unsafe.blockedSteps.length === 1);
    assert.equal(unsafe.report, null);
  });
});
