import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { EncryptedProviderRuntimeStore } from "./provider-brain-persistence.ts";

const snapshot = {
  schedules: [], queuedTasks: [], deadLetters: [], pendingApprovals: [], auditArchiveBase64: "",
  killSwitchActive: false, lastTransportSequence: 0, idempotencyKeys: [],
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
