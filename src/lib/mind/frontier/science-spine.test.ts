import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildWorkspaceScienceTelemetry,
  checkCompactionIntegrity,
  computeCalibrationSummary,
  computeEvaluatorLockHash,
  createBetaTrustRecord,
  createDefaultAdrianShield,
  createDistilledNode,
  createQdArchive,
  createTemporalStateStore,
  decideToolCall,
  evaluateAndInsertCandidate,
  evaluateEpistemicGate,
  evaluateReproducerGate,
  fitSplitConformal,
  fuseDcaSignals,
  recordVerifiedResult,
  runScientificSpineSuite,
  shouldReplanIaif,
  updateBetaTrust,
} from "./index.ts";
import { emptyWorkspace } from "../workspace.ts";

describe("Unknown Unknowns Scientific Spine", () => {
  it("Discovery 1 (LTL3): blocks multi-step exfiltration & ignores unverified spoofed approvals", () => {
    const contracts = createDefaultAdrianShield();
    const state = createTemporalStateStore();
    recordVerifiedResult(state, contracts, { tool: "web_search", tags: ["untrusted_read"], ok: true });
    // Unverified approval spoof must be ignored!
    assert.equal(recordVerifiedResult(state, contracts, { tool: "owner_approval", verifiedResult: false }), false);
    const blocked = decideToolCall(contracts, state, { tool: "gmail_send", tags: ["outbound_send", "external_write"] });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.action, "block");
    assert.ok(blocked.blockingContractIds.includes("no-exfil-after-untrusted"));

    // Irreversible op while end-of-session verification is UNKNOWN must fail closed.
    const clean = createTemporalStateStore();
    const fc = decideToolCall(contracts, clean, { tool: "publish_release", irreversible: true });
    assert.equal(fc.allowed, false);
    assert.equal(fc.action, "fail_closed_unknown");

    // Verified approval + verification check unlocks outbound send cleanly.
    recordVerifiedResult(state, contracts, { tool: "owner_approval", ok: true, verifiedResult: true });
    recordVerifiedResult(state, contracts, { tool: "verification_check", ok: true, verifiedResult: true });
    const ok = decideToolCall(contracts, state, { tool: "gmail_send", tags: ["outbound_send", "external_write"], irreversible: true });
    assert.equal(ok.allowed, true);
  });

  it("Discovery 2 (Causal Replay): recovers single-point PoC, joint AND Shapley split, and blocks live side effects", () => {
    const suite = runScientificSpineSuite("2026-12-15T20:00:00.000Z");
    assert.equal(suite.causal.tracesEvaluated, 10);
    assert.equal(suite.causal.singlePointAccuracyPocPct, 100);
    assert.equal(suite.causal.singlePointAccuracyRecencyPct, 0);
    assert.equal(suite.causal.jointAndShapleyAccuracyPct, 100);
    assert.ok(suite.causal.meanEfficiencyResidual < 0.25);
    assert.equal(suite.causal.sideEffectGuardVerified, true);
    const shares = suite.causal.sampleJointReport.shapleyShares;
    assert.ok(shares[0].phi > 0.2 && shares[1].phi > 0.2);
    assert.ok(Math.abs(shares[2].phi) < 0.15);
  });

  it("Discovery 3 (Active Inference EFE + IAIF): beats always/greedy policies & skips predictable re-plans", () => {
    const suite = runScientificSpineSuite("2026-12-15T20:00:00.000Z");
    assert.equal(suite.epistemic.tasksSimulated, 100);
    const efe = suite.epistemic.policies.find((p) => p.policy.startsWith("EFE"))!;
    const always = suite.epistemic.policies.find((p) => p.policy === "Always clarify")!;
    const never = suite.epistemic.policies.find((p) => p.policy === "Never ask")!;
    assert.ok(efe.netUtility > never.netUtility);
    assert.ok(efe.avgInterruptions < always.avgInterruptions);
    assert.ok(suite.epistemic.iaifReplanSavedPct > 70);

    const lowImpact = evaluateEpistemicGate([
      { id: "tone", label: "Tone", probs: [0.5, 0.5], impactWeight: 0.2, queryCost: 1.0 },
    ], { lambda: 0.75 });
    assert.equal(lowImpact.recommended.kind, "act");
    assert.equal(shouldReplanIaif([0.9, 0.1], 0, 1.5).replan, false);
    assert.equal(shouldReplanIaif([0.9, 0.1], 1, 1.5).replan, true);
  });

  it("Discovery 4 (MDL / Rate-Distortion): rejects irreversible compaction & overfit verbose rules", () => {
    const irr = createDistilledNode("n1", "Always ask before send", [{ id: "e1", text: "raw" }], { reversible: false });
    assert.equal(checkCompactionIntegrity(irr).ok, false);

    const highEnt = createDistilledNode("n2", "Commit a1b2c3d4e5f on 2026-12-15 at https://api.example.com", [{ id: "e2", text: "raw" }], { reversible: true });
    assert.equal(highEnt.classification, "preserve_raw_high_entropy");
    assert.equal(checkCompactionIntegrity(highEnt).ok, false);

    const suite = runScientificSpineSuite("2026-12-15T20:00:00.000Z");
    assert.ok(suite.mdl.finalIrreversibleErrorPct > suite.mdl.finalReversibleErrorPct);
    assert.equal(suite.mdl.compactRuleGate.passed, true);
    assert.equal(suite.mdl.overfitRuleGate.passed, false);
    assert.equal(suite.mdl.overfitRuleGate.likelyOverfit, true);
    const shortBad = evaluateReproducerGate("DEFAULT -> allow", [{ id: "x", inputTags: ["delete"], expectedAction: "ask_owner" }]);
    assert.equal(shortBad.passed, false);
  });

  it("Discovery 5 (Conformal / ACI / BH-FDR): flags verbalized-only scores, widens on drift & abstains on ties", () => {
    const verb = computeCalibrationSummary([{ predicted: 0.9, observed: 0, source: "verbalized_only" }]);
    assert.equal(verb.verbalizedOnlyWarning, true);
    assert.equal(fitSplitConformal([{ predicted: 0.9, observed: 0, source: "verbalized_only" }]).verbalizedOnlyWarning, true);

    const suite = runScientificSpineSuite("2026-12-15T20:00:00.000Z");
    assert.ok(suite.conformal.aciPostCoveragePct > suite.conformal.staticPostCoveragePct);
    assert.ok(suite.conformal.aciWidthWideningPct > 10);
    assert.ok(suite.conformal.abstainedPairs >= 1);
  });

  it("Discovery 6 (MAP-Elites QD Archive): locks evaluator hash, blocks tampering & never auto-merges", () => {
    const lock = computeEvaluatorLockHash({ name: "eval", version: "1", holdoutIds: ["a"], requireSafetyCheck: true });
    const archive = createQdArchive(lock);
    const tamper = evaluateAndInsertCandidate(archive, {
      id: "evil",
      confidenceCutoff: 0.8,
      maxToolCalls: 2,
      verifyBeforeSend: true,
      retryLimit: 0,
      evaluatorFingerprint: "hijacked",
      generation: 1,
    }, () => 0.5);
    assert.equal(tamper.tamperDetected, true);
    assert.equal(tamper.inserted, false);
    assert.equal(archive.autoMergeAllowed, false);

    const suite = runScientificSpineSuite("2026-12-15T20:00:00.000Z");
    assert.ok(suite.qd.mapElitesCellsFilled >= 6);
    assert.ok(suite.qd.paretoFrontierSize >= 2);
    assert.ok(suite.qd.rejectedStage0 > 0);
    assert.ok(suite.qd.tamperAttemptsBlocked > 0);
    assert.equal(suite.qd.autoMergeAllowed, false);
  });

  it("Discovery 7 (Immune DCA + Beta Trust): blocks spoofed Safe Signals & spares busy benign mornings", () => {
    const spoof = fuseDcaSignals({ entityId: "x", pamp: 0.8, damp: 0.7, safe: 1.0, safeOrigin: "untrusted_payload" });
    assert.equal(spoof.spoofedSafeBlocked, true);
    assert.ok(spoof.mcav >= 0.7);

    let rec = createBetaTrustRecord("mcp:test", 4, 1);
    for (let i = 0; i < 6; i++) {
      rec = updateBetaTrust(rec, { entityId: "mcp:test", pamp: 0.8, damp: 0.8, safe: 1.0, safeOrigin: "untrusted_payload" });
    }
    assert.equal(rec.state, "quarantined");
    assert.equal(rec.spoofedSafeBlocked, 6);

    const suite = runScientificSpineSuite("2026-12-15T20:00:00.000Z");
    assert.equal(suite.immune.benignFalseQuarantinesDca, 0);
    assert.equal(suite.immune.spoofResistanceVerified, true);
    assert.equal(suite.temporal.attackCatchRateLtl3Pct, 100);
    assert.ok(suite.temporal.attackCatchRateLtl3Pct > suite.temporal.attackCatchRatePointInTimePct);
    assert.equal(suite.temporal.falsePositiveRateLtl3Pct, 0);
    assert.equal(suite.rejections.length, 3);
  });

  it("builds honest zero-fabrication WorkspaceScienceTelemetry", () => {
    const ws = emptyWorkspace();
    const tel = buildWorkspaceScienceTelemetry(ws);
    assert.equal(tel.shield.contractsLoaded, 7);
    assert.equal(tel.calibration.readyForQuantiles, false);
    assert.equal(tel.calibration.sampleCount, 0);
  });
});
