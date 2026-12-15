import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { EncryptedProviderRuntimeStore, captureProviderRuntimeSnapshot, restoreProviderRuntimeSnapshot } from "./provider-brain-persistence.ts";
import { BrainScheduler, CompressedAuditLog, CostCircuitBreaker, DeadLetterQueue, DryRunBrainAdapter, KillSwitch, ProviderBrain, ProviderRouter, ProvisionalReviewLedger, VerifierTransitionTracker } from "./provider-brain.ts";

const snapshot = {
  schedules: [], queuedTasks: [], deadLetters: [], pendingApprovals: [], auditArchiveBase64: "",
  killSwitchActive: false, lastTransportSequence: 0, idempotencyKeys: [], idempotencyResults: [], provisionalReviews: [],
};

test("runtime persistence encrypts owner-scoped snapshots and round-trips state", async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-runtime-store-"));
  const key = randomBytes(32);
  const store = new EncryptedProviderRuntimeStore({ rootDirectory: root, keyProvider: { getKey: async () => key }, now: () => 1_800_000_000_000 });
  try {
    await store.save("owner-a", { ...snapshot, lastTransportSequence: 9, killSwitchActive: true });
    const saved = await readFile(store.path("owner-a"), "utf8");
    assert.doesNotMatch(saved, /owner-a|killSwitchActive|lastTransportSequence/);
    const loaded = await store.load("owner-a");
    assert.equal(loaded?.ownerId, "owner-a");
    assert.equal(loaded?.lastTransportSequence, 9);
    assert.equal(loaded?.killSwitchActive, true);
    assert.equal(await store.load("owner-b"), null);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("runtime persistence rejects cross-owner and tampered state", async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-runtime-store-"));
  const key = randomBytes(32);
  const store = new EncryptedProviderRuntimeStore({ rootDirectory: root, keyProvider: { getKey: async () => key } });
  try {
    await store.save("owner-a", snapshot);
    const path = store.path("owner-a");
    const raw = JSON.parse(await readFile(path, "utf8"));
    raw.ciphertext = Buffer.from("tampered").toString("base64url");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path, JSON.stringify(raw));
    await assert.rejects(store.load("owner-a"));
    assert.notEqual(store.path("owner-a"), store.path("owner-b"));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("runtime persistence serializes concurrent writes and validates owner and sequence", async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-runtime-store-"));
  const key = randomBytes(32);
  const store = new EncryptedProviderRuntimeStore({ rootDirectory: root, keyProvider: { getKey: async () => key } });
  try {
    await Promise.all([
      store.save("owner-a", { ...snapshot, lastTransportSequence: 1 }),
      store.save("owner-a", { ...snapshot, lastTransportSequence: 2 }),
    ]);
    const loaded = await store.load("owner-a");
    assert.ok([1, 2].includes(loaded!.lastTransportSequence));
    await assert.rejects(store.save("../bad", snapshot));
    await assert.rejects(store.save("owner-a", { ...snapshot, lastTransportSequence: -1 }));
    assert.equal(await store.delete("owner-a"), true);
    assert.equal(await store.delete("owner-a"), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("runtime snapshot captures and restores owner-scoped queue, dead letters, schedules, approvals, audit and kill state", async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-runtime-coordinator-"));
  const key = randomBytes(32);
  const store = new EncryptedProviderRuntimeStore({ rootDirectory: root, keyProvider: { getKey: async () => key } });
  const makeRuntime = () => {
    const brain = new ProviderBrain("mock", new DryRunBrainAdapter({}));
    const router = new ProviderRouter({ ownerId: "owner", brains: [brain], fallbacks: { read: ["mock"] }, costCircuitBreaker: new CostCircuitBreaker({ currency: "USD", dailyCeiling: 10 }), deadLetters: new DeadLetterQueue() });
    const audit = new CompressedAuditLog();
    const killSwitch = new KillSwitch(audit, router.deadLetters);
    const scheduler = new BrainScheduler(router, () => 0.5);
    const provisionalReviewLedger = new ProvisionalReviewLedger();
    const verifierTransition = new VerifierTransitionTracker();
    return { router, audit, killSwitch, scheduler, provisionalReviewLedger, verifierTransition };
  };
  try {
    const first = makeRuntime();
    const task = { ownerId: "owner", id: "queued-1", taskType: "read", prompt: "fixture", riskTier: "low" as const, sessionId: "s", policyVersion: 1 };
    assert.equal((await first.router.dispatch(task)).status, "queued");
    first.router.deadLetters.enqueue({ task, providerUsed: "mock", capabilityMapSnapshot: { providerId: "mock", snapshotId: "cap", probedAt: new Date().toISOString(), models: [], agenticSurfaces: {}, usage: {}, currency: "USD" }, failureType: "outage", policyVersion: 1, rawResponse: { reason: "fixture" } });
    first.router.approvals.create(task);
    first.scheduler.register({ ownerId: "owner", id: "daily", enabled: true, localTime: "03:00", timeZone: "Africa/Lagos", taskType: "read", prompt: "daily", riskTier: "low", sessionId: "s", policyVersion: 1 }, Date.parse("2026-12-15T00:00:00Z"));
    first.audit.append({ kind: "fixture", payload: { ok: true } });
    first.provisionalReviewLedger.register("provisional-1", "provisional-complete", Date.now());
    const pass = { status: "pass", checks: { runtime: "pass" }, reason: "passed", diagnostics: [], releaseClass: "green-verified" } as const;
    first.verifierTransition.recordComparison(pass, pass, Date.now());
    first.killSwitch.activate("fixture-recovery");
    const snapshot = captureProviderRuntimeSnapshot({ ownerId: "owner", ...first, lastTransportSequence: 7, idempotencyKeys: ["idempotency-1"], idempotencyResults: [{ taskId: "idempotency-1", result: { status: "completed" }, expiresAt: Date.now() + 60_000 }] });
    await store.save("owner", snapshot);
    const loaded = await store.load("owner");
    assert.ok(loaded);
    const second = makeRuntime();
    const restored = restoreProviderRuntimeSnapshot(loaded!, { ownerId: "owner", ...second });
    assert.equal(restored.lastTransportSequence, 7);
    assert.deepEqual(restored.idempotencyKeys, ["idempotency-1"]);
    assert.equal(restored.idempotencyResults[0].taskId, "idempotency-1");
    assert.equal(second.router.queuedTasks.length, 1);
    assert.equal(second.router.deadLetters.list().length, 1);
    assert.equal(second.router.approvals.exportState().length, 1);
    assert.equal(second.scheduler.list().length, 1);
    assert.equal(second.provisionalReviewLedger.dailyDigest().length, 1);
    assert.deepEqual(second.verifierTransition.exportState(), first.verifierTransition.exportState());
    assert.ok(second.audit.exportCompressed().byteLength > 0);
    assert.equal(second.killSwitch.active, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});
