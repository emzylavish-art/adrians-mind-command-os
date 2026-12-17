import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type {
  BrainSchedule, BrainScheduler, BrainTask, CompressedAuditLog,
  CostCircuitBreaker, CostCircuitState, DeadLetterRecord, KillSwitch, ProviderBrainRuntime, ProviderRouter, RouterDispatchResult, ProvisionalReviewLedger, ProvisionalReviewRecord, VerifierTransitionState, VerifierTransitionTracker,
} from "./provider-brain.ts";

export interface RuntimeStateKeyProvider {
  getKey(ownerId: string): Promise<Uint8Array>;
}
export interface ProviderRuntimeSnapshot {
  schemaVersion: 1;
  ownerId: string;
  capturedAt: string;
  schedules: BrainSchedule[];
  queuedTasks: BrainTask[];
  deadLetters: DeadLetterRecord[];
  pendingApprovals: Array<{ id: string; fingerprint: string; createdAt: number; timeoutMs: number; state: "pending" | "approved" }>;
  auditArchiveBase64: string;
  killSwitchActive: boolean;
  lastTransportSequence: number;
  idempotencyKeys: string[];
  idempotencyResults: Array<{ taskId: string; result: RouterDispatchResult; expiresAt: number }>;
  provisionalReviews: ProvisionalReviewRecord[];
  verifierTransition?: VerifierTransitionState;
  costCircuit?: CostCircuitState;
}
interface EncryptedDocument {
  format: "adrian-mindos-provider-runtime";
  version: 1;
  ownerHash: string;
  iv: string;
  ciphertext: string;
  tag: string;
}
const MAX_STATE_BYTES = 50 * 1024 * 1024;
function assertOwner(ownerId: string): void {
  if (!ownerId.trim() || ownerId.length > 256 || ownerId.includes("/") || ownerId.includes("\\") || [...ownerId].some(character => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  })) throw new Error("Invalid runtime state owner");
}
function encrypt(key: Uint8Array, ownerHash: string, plain: Buffer): EncryptedDocument {
  if (key.byteLength !== 32) throw new Error("Runtime state key must be 256 bits");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`adrian-mindos-runtime:${ownerHash}:1`));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { format: "adrian-mindos-provider-runtime", version: 1, ownerHash, iv: iv.toString("base64url"), ciphertext: ciphertext.toString("base64url"), tag: cipher.getAuthTag().toString("base64url") };
}
function decrypt(key: Uint8Array, document: EncryptedDocument): Buffer {
  if (key.byteLength !== 32) throw new Error("Runtime state key must be 256 bits");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(document.iv, "base64url"));
  decipher.setAAD(Buffer.from(`adrian-mindos-runtime:${document.ownerHash}:1`));
  decipher.setAuthTag(Buffer.from(document.tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(document.ciphertext, "base64url")), decipher.final()]);
}

/** Owner-scoped encrypted persistence for scheduler, queue, approvals, audit and recovery snapshots. */
export class EncryptedProviderRuntimeStore {
  #root: string;
  #keys: RuntimeStateKeyProvider;
  #now: () => number;
  #tails = new Map<string, Promise<void>>();
  constructor(input: { rootDirectory: string; keyProvider: RuntimeStateKeyProvider; now?: () => number }) {
    this.#root = resolve(input.rootDirectory);
    this.#keys = input.keyProvider;
    this.#now = input.now ?? Date.now;
  }
  #ownerHash(ownerId: string): string { assertOwner(ownerId); return createHash("sha256").update(ownerId).digest("hex"); }
  path(ownerId: string): string { return resolve(this.#root, `${this.#ownerHash(ownerId)}.runtime.enc`); }
  async #locked<T>(ownerId: string, operation: () => Promise<T>): Promise<T> {
    const key = this.#ownerHash(ownerId);
    const previous = this.#tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolveGate => { release = resolveGate; });
    const tail = previous.catch(() => undefined).then(() => gate);
    this.#tails.set(key, tail);
    await previous.catch(() => undefined);
    try { return await operation(); }
    finally { release(); if (this.#tails.get(key) === tail) this.#tails.delete(key); }
  }
  async save(ownerId: string, snapshot: Omit<ProviderRuntimeSnapshot, "schemaVersion" | "ownerId" | "capturedAt"> & Partial<Pick<ProviderRuntimeSnapshot, "capturedAt">>): Promise<void> {
    return this.#locked(ownerId, async () => {
      const ownerHash = this.#ownerHash(ownerId);
      const complete: ProviderRuntimeSnapshot = { ...snapshot, schemaVersion: 1, ownerId, capturedAt: snapshot.capturedAt ?? new Date(this.#now()).toISOString() };
      if (!Number.isSafeInteger(complete.lastTransportSequence) || complete.lastTransportSequence < 0) throw new Error("Invalid persisted transport sequence");
      const plain = Buffer.from(JSON.stringify(complete));
      if (plain.byteLength > MAX_STATE_BYTES) throw new Error("Provider runtime snapshot exceeds the 50 MiB limit");
      const key = await this.#keys.getKey(ownerId);
      const document = encrypt(key, ownerHash, plain);
      const target = this.path(ownerId);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      const temporary = `${target}.${randomBytes(8).toString("hex")}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(document), { mode: 0o600, flag: "wx" });
        await rename(temporary, target);
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
    });
  }
  async load(ownerId: string): Promise<ProviderRuntimeSnapshot | null> {
    return this.#locked(ownerId, async () => {
      const target = this.path(ownerId);
      let raw: string;
      try { raw = await readFile(target, "utf8"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
      if (Buffer.byteLength(raw) > MAX_STATE_BYTES * 2) throw new Error("Encrypted provider runtime snapshot exceeds the import limit");
      const document = JSON.parse(raw) as EncryptedDocument;
      const ownerHash = this.#ownerHash(ownerId);
      if (document.format !== "adrian-mindos-provider-runtime" || document.version !== 1 || document.ownerHash !== ownerHash) throw new Error("Invalid or cross-owner runtime state document");
      const key = await this.#keys.getKey(ownerId);
      const snapshot = JSON.parse(decrypt(key, document).toString("utf8")) as ProviderRuntimeSnapshot;
      if (snapshot.schemaVersion !== 1 || snapshot.ownerId !== ownerId || !Number.isFinite(Date.parse(snapshot.capturedAt)) ||
        !Array.isArray(snapshot.schedules) || !Array.isArray(snapshot.queuedTasks) || !Array.isArray(snapshot.deadLetters) ||
        !Array.isArray(snapshot.pendingApprovals) || typeof snapshot.auditArchiveBase64 !== "string" ||
        typeof snapshot.killSwitchActive !== "boolean" || !Number.isSafeInteger(snapshot.lastTransportSequence) ||
        !Array.isArray(snapshot.idempotencyKeys) || !Array.isArray(snapshot.idempotencyResults) || !Array.isArray(snapshot.provisionalReviews) ||
        (snapshot.costCircuit !== undefined && (!snapshot.costCircuit || typeof snapshot.costCircuit !== "object" || !Array.isArray(snapshot.costCircuit.reserved))) ||
        (snapshot.verifierTransition !== undefined && (!snapshot.verifierTransition || typeof snapshot.verifierTransition !== "object" || !Array.isArray(snapshot.verifierTransition.disagreements)))) throw new Error("Invalid provider runtime snapshot payload");
      return snapshot;
    });
  }
  async delete(ownerId: string): Promise<boolean> {
    return this.#locked(ownerId, async () => {
      try { await unlink(this.path(ownerId)); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
    });
  }
}


export function captureProviderRuntimeSnapshot(input: {
  ownerId: string;
  router: ProviderRouter;
  scheduler: BrainScheduler;
  audit: CompressedAuditLog;
  killSwitch: KillSwitch;
  lastTransportSequence: number;
  idempotencyKeys?: string[];
  idempotencyResults?: Array<{ taskId: string; result: RouterDispatchResult; expiresAt: number }>;
  provisionalReviewLedger?: ProvisionalReviewLedger;
  verifierTransition?: VerifierTransitionTracker;
  cost?: CostCircuitBreaker;
}): Omit<ProviderRuntimeSnapshot, "schemaVersion" | "capturedAt"> {
  if (input.router.ownerId !== input.ownerId) throw new Error("Runtime snapshot owner does not match the router owner");
  if (!Number.isSafeInteger(input.lastTransportSequence) || input.lastTransportSequence < 0) throw new Error("Invalid transport sequence");
  const idempotencyKeys = [...new Set(input.idempotencyKeys ?? [])];
  if (idempotencyKeys.length > 10_000 || idempotencyKeys.some(key => !key || key.length > 256)) throw new Error("Invalid runtime idempotency-key set");
  return {
    ownerId: input.ownerId,
    schedules: input.scheduler.list(),
    queuedTasks: input.router.queuedTasks,
    deadLetters: input.router.deadLetters.list(),
    pendingApprovals: input.router.approvals.exportState(),
    auditArchiveBase64: input.audit.exportCompressed().toString("base64"),
    killSwitchActive: input.killSwitch.active,
    lastTransportSequence: input.lastTransportSequence,
    idempotencyKeys,
    idempotencyResults: structuredClone(input.idempotencyResults ?? []),
    provisionalReviews: input.provisionalReviewLedger?.exportState() ?? [],
    verifierTransition: input.verifierTransition?.exportState() ?? { startedAt: null, samples: 0, agreements: 0, disagreements: [] },
    costCircuit: input.cost?.exportState(),
  };
}

export function restoreProviderRuntimeSnapshot(snapshot: ProviderRuntimeSnapshot, input: {
  ownerId: string;
  router: ProviderRouter;
  scheduler: BrainScheduler;
  audit: CompressedAuditLog;
  killSwitch: KillSwitch;
  provisionalReviewLedger?: ProvisionalReviewLedger;
  verifierTransition?: VerifierTransitionTracker;
  cost?: CostCircuitBreaker;
  now?: () => number;
}): { lastTransportSequence: number; idempotencyKeys: string[]; idempotencyResults: Array<{ taskId: string; result: RouterDispatchResult; expiresAt: number }> } {
  if (snapshot.ownerId !== input.ownerId || input.router.ownerId !== input.ownerId) throw new Error("Runtime snapshot belongs to a different owner");
  if (snapshot.schemaVersion !== 1) throw new Error("Unsupported provider runtime snapshot version");
  if (snapshot.deadLetters.some(record => record.task.ownerId !== input.ownerId) || snapshot.queuedTasks.some(task => task.ownerId !== input.ownerId) || snapshot.schedules.some(schedule => schedule.ownerId !== input.ownerId)) {
    throw new Error("Runtime snapshot contains cross-owner task data");
  }
  input.router.deadLetters.restoreState(snapshot.deadLetters);
  input.router.restoreQueuedTasks(snapshot.queuedTasks);
  input.router.approvals.restoreState(snapshot.pendingApprovals, input.now?.() ?? Date.now());
  input.scheduler.restoreState(input.ownerId, snapshot.schedules);
  input.audit.importCompressed(Buffer.from(snapshot.auditArchiveBase64, "base64"));
  input.killSwitch.restoreActive(snapshot.killSwitchActive);
  input.provisionalReviewLedger?.restoreState(snapshot.provisionalReviews);
  if (input.verifierTransition) input.verifierTransition.restoreState(snapshot.verifierTransition ?? { startedAt: null, samples: 0, agreements: 0, disagreements: [] });
  if (input.cost && snapshot.costCircuit) input.cost.restoreState(snapshot.costCircuit);
  return { lastTransportSequence: snapshot.lastTransportSequence, idempotencyKeys: [...snapshot.idempotencyKeys], idempotencyResults: structuredClone(snapshot.idempotencyResults) };
}


export interface ProviderRuntimeSnapshotRepository {
  save(snapshot: ProviderRuntimeSnapshot): Promise<void>;
  load(): Promise<ProviderRuntimeSnapshot | null>;
  remove(): Promise<boolean | void>;
}

/** Binds the existing owner-scoped encrypted file store to the common snapshot repository contract. */
export class OwnerScopedEncryptedRuntimeRepository implements ProviderRuntimeSnapshotRepository {
  #store: EncryptedProviderRuntimeStore;
  #ownerId: string;
  constructor(store: EncryptedProviderRuntimeStore, ownerId: string) {
    if (!ownerId.trim()) throw new Error("Runtime repository requires an owner");
    this.#store = store;
    this.#ownerId = ownerId;
  }
  async save(snapshot: ProviderRuntimeSnapshot): Promise<void> {
    if (snapshot.ownerId !== this.#ownerId) throw new Error("Cross-owner runtime snapshot save denied");
    await this.#store.save(this.#ownerId, snapshot);
  }
  load(): Promise<ProviderRuntimeSnapshot | null> { return this.#store.load(this.#ownerId); }
  remove(): Promise<boolean> { return this.#store.delete(this.#ownerId); }
}

/** One coordinator saves/restores every restart-sensitive subsystem as one owner-bound snapshot. */
export class ProviderBrainRuntimePersistenceCoordinator {
  #ownerId: string;
  #runtime: ProviderBrainRuntime;
  #repository: ProviderRuntimeSnapshotRepository;
  #now: () => number;
  #restored = false;
  constructor(input: { ownerId: string; runtime: ProviderBrainRuntime; repository: ProviderRuntimeSnapshotRepository; now?: () => number }) {
    if (!input.ownerId.trim() || input.runtime.ownerId !== input.ownerId) throw new Error("Runtime persistence owner mismatch");
    this.#ownerId = input.ownerId;
    this.#runtime = input.runtime;
    this.#repository = input.repository;
    this.#now = input.now ?? Date.now;
  }
  async save(): Promise<ProviderRuntimeSnapshot> {
    if (!this.#restored) await this.restore();
    const timestamp = this.#now();
    if (!Number.isFinite(timestamp)) throw new Error("Invalid runtime persistence timestamp");
    const snapshot: ProviderRuntimeSnapshot = {
      ...captureProviderRuntimeSnapshot({
        ownerId: this.#ownerId,
        router: this.#runtime.router,
        scheduler: this.#runtime.scheduler,
        audit: this.#runtime.audit,
        killSwitch: this.#runtime.killSwitch,
        lastTransportSequence: this.#runtime.executor.lastSequence,
        idempotencyKeys: this.#runtime.executor.idempotencyKeys,
        idempotencyResults: this.#runtime.executor.exportIdempotencyResults(),
        provisionalReviewLedger: this.#runtime.provisionalReviews,
        verifierTransition: this.#runtime.verifierTransition,
        cost: this.#runtime.cost,
      }),
      schemaVersion: 1,
      capturedAt: new Date(timestamp).toISOString(),
    };
    await this.#repository.save(snapshot);
    return snapshot;
  }
  async restore(): Promise<boolean> {
    const snapshot = await this.#repository.load();
    if (!snapshot) { this.#restored = true; return false; }
    const restored = restoreProviderRuntimeSnapshot(snapshot, {
      ownerId: this.#ownerId,
      router: this.#runtime.router,
      scheduler: this.#runtime.scheduler,
      audit: this.#runtime.audit,
      killSwitch: this.#runtime.killSwitch,
      provisionalReviewLedger: this.#runtime.provisionalReviews,
      verifierTransition: this.#runtime.verifierTransition,
      cost: this.#runtime.cost,
      now: this.#now,
    });
    this.#runtime.executor.restoreState({ lastSequence: restored.lastTransportSequence, idempotencyResults: restored.idempotencyResults });
    this.#restored = true;
    return true;
  }
  async remove(): Promise<boolean | void> { this.#restored = false; return this.#repository.remove(); }
}
