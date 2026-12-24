import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { productionArgon2idEngine } from "./provider-brain-argon2id.ts";

export const BRAIN_STATES = ["alive", "degraded", "dead"] as const;
export type BrainSessionState = typeof BRAIN_STATES[number];
export const BRAIN_FAILURE_TYPES = ["dom-break", "outage", "cap-hit", "auth-expired", "injection-detected", "unknown"] as const;
export type BrainFailureType = typeof BRAIN_FAILURE_TYPES[number];
export type RiskTier = "low" | "medium" | "high" | "unknown";
export type PermissionMode = "auto-allow" | "ask-first" | "deny";

export interface CapabilityMap {
  providerId: string;
  snapshotId: string;
  probedAt: string;
  models: string[];
  selectedModel?: string;
  agenticSurfaces: Record<string, boolean>;
  usage: { windowId?: string; remaining?: number; capacity?: number; remainingPercent?: number; resetsAt?: string };
  currency: string;
  metadata?: Record<string, unknown>;
}

export interface CostEstimate {
  amount: number;
  currency: string;
  executorAmount?: number;
  executorCurrency?: string;
}

/** Exactly five outputs are returned for every provider call. */
export interface BrainCallResult {
  capabilityMap: CapabilityMap;
  sessionState: BrainSessionState;
  costEstimate: CostEstimate;
  failureType: BrainFailureType;
  rawResponse: unknown;
}

export interface BrainTask {
  /** Must be taken from the authenticated server session, never from browser-supplied ownership claims. */
  ownerId: string;
  id: string;
  providerId?: string;
  taskType: string;
  prompt: string;
  riskTier: RiskTier;
  sessionId: string;
  policyVersion: number;
  /** Server-issued approval receipt ids are supplied separately to ProviderRouter.dispatch. */
  signal?: AbortSignal;
  paid?: boolean;
  estimatedCost?: number;
  currency?: string;
  /** Marks sensitive payloads that must never fall back to another provider without explicit owner approval. */
  confidential?: boolean;
  metadata?: Record<string, unknown>;
}

export interface AdapterProbe {
  reachable: boolean;
  contractValid: boolean;
  challengeDetected?: boolean;
  capabilities: Omit<CapabilityMap, "providerId" | "snapshotId" | "probedAt">;
  failureType?: BrainFailureType;
  raw?: unknown;
}

export interface AdapterDispatchResult {
  ok: boolean;
  rawResponse: unknown;
  failureType?: BrainFailureType;
  httpStatus?: number;
  cost?: number;
  currency?: string;
  executorCost?: number;
  executorCurrency?: string;
  /** False only when the provider adapter can prove no request was sent. */
  dispatched?: boolean;
}

export interface ProviderBrainAdapter {
  probe(): Promise<AdapterProbe>;
  dispatch(task: BrainTask): Promise<AdapterDispatchResult>;
  healthCheck(): Promise<{ reachable: boolean; contractValid: boolean; challengeDetected?: boolean; detail?: string }>;
  estimateCost?(task: BrainTask, capabilities: CapabilityMap): Promise<CostEstimate | null>;
  wake?(): Promise<void>;
  sleep?(): Promise<void>;
  destroy?(): Promise<void>;
}

export interface BrainModule {
  readonly id: string;
  wake(): Promise<void>;
  sleep(): Promise<void>;
  healthCheck(): Promise<{ state: BrainSessionState; failureType: BrainFailureType; detail: string }>;
  destroy(): Promise<void>;
  estimateCost(task: BrainTask): Promise<CostEstimate | null>;
  execute(task: BrainTask): Promise<BrainCallResult>;
  get capabilityMap(): CapabilityMap;
  get sessionState(): BrainSessionState;
}

function emptyCapabilities(providerId: string, currency = "USD"): CapabilityMap {
  return { providerId, snapshotId: "unprobed", probedAt: new Date(0).toISOString(), models: [], agenticSurfaces: {}, usage: {}, currency };
}

function classifyFailure(value: unknown, httpStatus?: number): BrainFailureType {
  if (httpStatus === 401 || httpStatus === 403) return "auth-expired";
  if (httpStatus === 402 || httpStatus === 429) return "cap-hit";
  if (value && typeof value === "object") {
    const candidate = (value as { failureType?: unknown }).failureType;
    if (typeof candidate === "string" && (BRAIN_FAILURE_TYPES as readonly string[]).includes(candidate)) return candidate as BrainFailureType;
    const code = (value as { code?: unknown }).code;
    if (code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "ETIMEDOUT" || code === "ECONNRESET") return "outage";
  }
  return "unknown";
}

function providerText(value: unknown, depth = 0): string {
  if (depth > 10) return "";
  if (typeof value === "string") return value.slice(0, 100_000);
  if (Array.isArray(value)) return value.slice(0, 100).map(item => providerText(item, depth + 1)).join("\n").slice(0, 200_000);
  if (!value || typeof value !== "object") return "";
  return Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !SECRET_FIELD.test(key))
    .slice(0, 100)
    .map(([, item]) => providerText(item, depth + 1))
    .join("\n")
    .slice(0, 200_000);
}

/** Provider implementation around supported API adapters. No cookie scraping, user-agent spoofing or browser-session reuse. */
export class ProviderBrain implements BrainModule {
  readonly id: string;
  #adapter: ProviderBrainAdapter;
  #capabilityMap: CapabilityMap;
  #state: BrainSessionState = "dead";
  #awake = false;
  #currency: string;

  constructor(id: string, adapter: ProviderBrainAdapter, currency = "USD") {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id)) throw new Error("Invalid provider id");
    this.id = id;
    this.#adapter = adapter;
    this.#currency = currency;
    this.#capabilityMap = emptyCapabilities(id, currency);
  }

  get capabilityMap(): CapabilityMap { return structuredClone(this.#capabilityMap); }
  get sessionState(): BrainSessionState { return this.#state; }

  async wake(): Promise<void> {
    this.#awake = false;
    try {
      await this.#adapter.wake?.();
      // A capability probe is mandatory and rebuilt on every wake; old snapshots are never reused.
      const probe = await this.#adapter.probe();
      if (probe.challengeDetected || probe.failureType === "auth-expired") {
        this.#state = "degraded";
        this.#capabilityMap = { ...emptyCapabilities(this.id, this.#currency), snapshotId: randomUUID(), probedAt: new Date().toISOString() };
        return;
      }
      if (!probe.reachable || probe.failureType === "outage") {
        this.#state = "dead";
        this.#capabilityMap = { ...emptyCapabilities(this.id, this.#currency), snapshotId: randomUUID(), probedAt: new Date().toISOString() };
        return;
      }
      if (!probe.contractValid || probe.failureType === "dom-break" || probe.failureType === "injection-detected") {
        this.#state = "degraded";
        this.#capabilityMap = { ...emptyCapabilities(this.id, this.#currency), snapshotId: randomUUID(), probedAt: new Date().toISOString() };
        return;
      }
      this.#capabilityMap = {
        ...probe.capabilities,
        ...(probe.failureType === "cap-hit" ? { usage: { ...probe.capabilities.usage, remaining: 0, remainingPercent: 0 } } : {}),
        providerId: this.id,
        snapshotId: randomUUID(),
        probedAt: new Date().toISOString(),
        currency: probe.capabilities.currency || this.#currency,
      };
      this.#awake = true;
      this.#state = "alive";
    } catch {
      this.#awake = false;
      this.#state = "dead";
      this.#capabilityMap = { ...emptyCapabilities(this.id, this.#currency), snapshotId: randomUUID(), probedAt: new Date().toISOString() };
    }
  }

  async sleep(): Promise<void> {
    try { await this.#adapter.sleep?.(); }
    finally {
      this.#awake = false;
      if (this.#state === "alive") this.#state = "degraded";
    }
  }

  async healthCheck(): Promise<{ state: BrainSessionState; failureType: BrainFailureType; detail: string }> {
    try {
      const health = await this.#adapter.healthCheck();
      if (health.challengeDetected) { this.#awake = false; this.#state = "degraded"; return { state: "degraded", failureType: "auth-expired", detail: health.detail ?? "Provider requires a supported re-authentication flow." }; }
      if (!health.reachable) { this.#awake = false; this.#state = "dead"; return { state: "dead", failureType: "outage", detail: health.detail ?? "Provider endpoint is unreachable." }; }
      if (!health.contractValid) { this.#awake = false; this.#state = "degraded"; return { state: "degraded", failureType: "dom-break", detail: health.detail ?? "Provider contract probe failed." }; }
      this.#state = this.#awake ? "alive" : "degraded";
      return { state: this.#state, failureType: "unknown", detail: health.detail ?? "Provider health check passed." };
    } catch {
      this.#awake = false;
      this.#state = "dead";
      return { state: "dead", failureType: "outage", detail: "Provider health check could not reach the adapter." };
    }
  }

  async estimateCost(task: BrainTask): Promise<CostEstimate | null> {
    const adapterEstimate = this.#adapter.estimateCost ? await this.#adapter.estimateCost(task, this.capabilityMap) : null;
    if (adapterEstimate) return adapterEstimate;
    if (finiteNonNegative(task.estimatedCost)) {
      return { amount: task.estimatedCost, currency: task.currency || this.#capabilityMap.currency || this.#currency };
    }
    return null;
  }

  async execute(task: BrainTask): Promise<BrainCallResult> {
    const noDispatch = (failureType: BrainFailureType, rawResponse: unknown): BrainCallResult => ({
      capabilityMap: this.capabilityMap,
      sessionState: this.#state,
      costEstimate: { amount: 0, currency: this.#capabilityMap.currency || this.#currency },
      failureType,
      rawResponse,
    });
    if (!this.#awake || this.#state !== "alive") return noDispatch(this.#state === "dead" ? "outage" : "unknown", { dispatched: false, reason: "Provider is not awake and healthy." });
    if (task.signal?.aborted) return noDispatch("unknown", { dispatched: false, canceled: true, reason: "Task was canceled before provider dispatch." });
    const injection = inspectUntrustedText(task.prompt);
    if (injection.detected) return noDispatch("injection-detected", { dispatched: false, reason: "Prompt blocked by the inbound content filter.", matches: injection.matches });
    try {
      const result = await this.#adapter.dispatch(task);
      if (task.signal?.aborted) return {
        capabilityMap: this.capabilityMap, sessionState: this.#state,
        costEstimate: { amount: finiteNonNegative(result.cost) ? result.cost : finiteNonNegative(task.estimatedCost) ? task.estimatedCost : 0, currency: result.currency || task.currency || this.#capabilityMap.currency || this.#currency, ...(finiteNonNegative(result.executorCost) ? { executorAmount: result.executorCost, executorCurrency: result.executorCurrency || this.#currency } : {}) },
        failureType: "unknown", rawResponse: { dispatched: true, canceled: true, rawResponse: result.rawResponse },
      };
      const inboundInjection = result.ok ? inspectUntrustedText(providerText(result.rawResponse)) : { detected: false, matches: [] as string[] };
      const classified = result.failureType ?? classifyFailure(result.rawResponse, result.httpStatus);
      const failureType = inboundInjection.detected ? "injection-detected" : result.ok && !result.failureType ? "unknown" : classified === "unknown" ? (result.ok ? "unknown" : "outage") : classified;
      if (failureType === "auth-expired" || failureType === "injection-detected" || failureType === "dom-break") { this.#awake = false; this.#state = "degraded"; }
      if (failureType === "outage") { this.#awake = false; this.#state = "dead"; }
      if (failureType === "cap-hit") this.#capabilityMap = { ...this.#capabilityMap, usage: { ...this.#capabilityMap.usage, remaining: 0, remainingPercent: 0 } };
      return {
        capabilityMap: this.capabilityMap,
        sessionState: this.#state,
        costEstimate: {
          amount: finiteNonNegative(result.cost) ? result.cost : finiteNonNegative(task.estimatedCost) ? task.estimatedCost : 0,
          currency: result.currency || task.currency || this.#capabilityMap.currency || this.#currency,
          ...(finiteNonNegative(result.executorCost) ? { executorAmount: result.executorCost, executorCurrency: result.executorCurrency || this.#currency } : {}),
        },
        failureType,
        rawResponse: result.rawResponse,
      };
    } catch (error) {
      if (task.signal?.aborted) return {
        capabilityMap: this.capabilityMap,
        sessionState: this.#state,
        costEstimate: { amount: finiteNonNegative(task.estimatedCost) ? task.estimatedCost : 0, currency: task.currency || this.#capabilityMap.currency || this.#currency },
        failureType: "unknown",
        rawResponse: { dispatched: true, canceled: true, error: error instanceof Error ? error.message : "Provider adapter canceled." },
      };
      const failureType = classifyFailure(error);
      return noDispatch(failureType === "unknown" ? "outage" : failureType, { dispatched: true, error: error instanceof Error ? error.message : "Provider adapter failed." });
    }
  }

  async destroy(): Promise<void> {
    try { await this.#adapter.destroy?.(); }
    finally {
      // Destroy clears the adapter's in-memory session only. The encrypted vault is deliberately untouched.
      this.#awake = false;
      this.#state = "dead";
      this.#capabilityMap = emptyCapabilities(this.id, this.#currency);
    }
  }
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export const DEFAULT_PERMISSION_POLICY = {
  version: 1,
  tiers: { low: "auto-allow", medium: "ask-first", high: "ask-first", unknown: "ask-first" },
} as const;
export interface PermissionPolicy {
  version: number;
  tiers: Record<RiskTier, PermissionMode>;
  standingRules?: Array<{ id: string; providerId: string; action: string; tier: RiskTier; mode: PermissionMode; version: number }>;
}
export interface PermissionRequest { providerId: string; action: string; tier: RiskTier; sessionId: string; policyVersion: number }
export interface PermissionDecision { mode: PermissionMode; allowed: boolean; needsApproval: boolean; reason: string; standingRuleId?: string }

/** High-risk auto-allow and unknown auto-allow are rejected, even if a stored policy requests them. */
export function validatePermissionPolicy(policy: PermissionPolicy): PermissionPolicy {
  if (!Number.isSafeInteger(policy.version) || policy.version < 1) throw new Error("Invalid permission policy version");
  const tiers = { ...policy.tiers };
  if (tiers.unknown !== "ask-first") throw new Error("Unknown-risk actions must always ask first.");
  for (const tier of ["low", "medium", "high", "unknown"] as const) {
    if (!["auto-allow", "ask-first", "deny"].includes(tiers[tier])) throw new Error(`Invalid permission mode for ${tier}`);
  }
  return { ...policy, tiers };
}

export class PermissionPolicyEngine {
  #policy: PermissionPolicy;
  #sessionDecisions = new Map<string, PermissionMode>();
  #classificationCounts = new Map<string, number>();
  constructor(policy: PermissionPolicy = structuredClone(DEFAULT_PERMISSION_POLICY)) { this.#policy = validatePermissionPolicy(policy); }
  get policyVersion(): number { return this.#policy.version; }
  get policy(): PermissionPolicy { return structuredClone(this.#policy); }
  decide(request: PermissionRequest): PermissionDecision {
    const standing = this.#policy.standingRules?.find(rule => rule.providerId === request.providerId && rule.action === request.action && rule.tier === request.tier);
    const key = `${request.sessionId}:${request.providerId}:${request.action}:${request.tier}`;
    const count = (this.#classificationCounts.get(key) ?? 0) + 1;
    this.#classificationCounts.set(key, count);
    if (request.policyVersion !== this.#policy.version) {
      return { mode: "deny", allowed: false, needsApproval: false, reason: "The task was created under a stale permission-policy version." };
    }
    if (request.tier === "unknown") {
      const remembered = this.#sessionDecisions.get(key);
      return remembered === "deny"
        ? { mode: "deny", allowed: false, needsApproval: false, reason: "Unknown-risk action was denied for this session." }
        : { mode: "ask-first", allowed: false, needsApproval: true, reason: "Unknown-risk actions require an explicit one-time approval." };
    }
    const sessionMode = this.#sessionDecisions.get(key);
    const mode = sessionMode ?? standing?.mode ?? this.#policy.tiers[request.tier];
    return {
      mode,
      allowed: mode === "auto-allow",
      needsApproval: mode === "ask-first",
      reason: sessionMode ? "Session-scoped decision applied." : standing ? `Standing rule ${standing.id} applied.` : `${request.tier}-risk policy applied.`,
      ...(standing && !sessionMode ? { standingRuleId: standing.id } : {}),
    };
  }
  recordSessionDecision(request: PermissionRequest, mode: PermissionMode): void {
    if (request.policyVersion !== this.#policy.version) throw new Error("Cannot record a session decision under a stale policy version.");
    if (request.tier === "unknown" && mode !== "deny") throw new Error("Unknown-risk actions require a one-time approval and cannot be remembered as an allow rule.");
    this.#sessionDecisions.set(`${request.sessionId}:${request.providerId}:${request.action}:${request.tier}`, mode);
  }
  standingRuleSuggestion(request: PermissionRequest): { count: number; suggest: boolean } {
    const key = `${request.sessionId}:${request.providerId}:${request.action}:${request.tier}`;
    const count = this.#classificationCounts.get(key) ?? 0;
    return { count, suggest: count >= 3 };
  }
  promoteToStandingRule(request: PermissionRequest, mode: PermissionMode, id = randomUUID()): void {
    if (request.policyVersion !== this.#policy.version) throw new Error("Cannot promote a standing rule under a stale policy version.");
    if (request.tier === "unknown" && mode !== "ask-first") throw new Error("Unknown-risk standing rules must remain ask-first.");
    const rules = (this.#policy.standingRules ?? []).filter(rule => !(rule.providerId === request.providerId && rule.action === request.action && rule.tier === request.tier));
    rules.push({ id, providerId: request.providerId, action: request.action, tier: request.tier, mode, version: this.#policy.version + 1 });
    this.#policy = validatePermissionPolicy({ ...this.#policy, version: this.#policy.version + 1, standingRules: rules });
  }
  rollbackStandingRule(id: string, prior: PermissionPolicy): void {
    if (!this.#policy.standingRules?.some(rule => rule.id === id)) return;
    this.#policy = validatePermissionPolicy({ ...prior, version: Math.max(this.#policy.version + 1, prior.version + 1) });
  }
}

export function resolveApproval(request: { createdAt: number; timeoutMs?: number }, decision: "approve" | "deny" | "timeout", now = Date.now()): "approved" | "denied" {
  const deadline = request.createdAt + (request.timeoutMs ?? 5 * 60_000);
  return decision === "approve" && now <= deadline ? "approved" : "denied";
}

export interface VaultKeyProvider { getKey(providerId: string): Promise<Uint8Array> }
export interface VaultMigration { (payload: Record<string, unknown>): Record<string, unknown> }
export interface Argon2idEngine {
  deriveKey(passphrase: string, salt: Uint8Array, options: { algorithm: "argon2id"; iterations: 21; memoryKiB: 65_536; parallelism: 1; keyLength: 32 }): Promise<Uint8Array>;
}

/** Testable lockout policy; native hosts enforce authentication before key use. */
export class BiometricFailureGuard {
  #failures = 0;
  #lockedUntil = 0;
  #now: () => number;
  constructor(now: () => number = Date.now) { this.#now = now; }
  get state(): { failures: number; lockedUntil: number; passcodeRequired: boolean } { return { failures: this.#failures, lockedUntil: this.#lockedUntil, passcodeRequired: this.#now() < this.#lockedUntil }; }
  recordBiometricAttempt(success: boolean): boolean {
    if (this.#now() < this.#lockedUntil) return false;
    if (success) { this.#failures = 0; return true; }
    this.#failures++;
    if (this.#failures >= 3) this.#lockedUntil = this.#now() + 30 * 60_000;
    return false;
  }
  recordPasscodeAttempt(success: boolean): boolean {
    if (this.#now() < this.#lockedUntil && !success) return false;
    if (success) { this.#failures = 0; this.#lockedUntil = 0; return true; }
    return false;
  }
}

export function createArgon2idEngine(derive: (passphrase: string, salt: Uint8Array, options: { type: "argon2id"; timeCost: 21; memoryCost: 65_536; parallelism: 1; hashLength: 32 }) => Promise<Uint8Array>): Argon2idEngine {
  return {
    deriveKey: (passphrase, salt, options) => {
      if (options.algorithm !== "argon2id" || options.iterations !== 21 || options.memoryKiB !== 65_536 || options.parallelism !== 1 || options.keyLength !== 32) throw new Error("Unsupported provider backup KDF parameters");
      return derive(passphrase, salt, { type: "argon2id", timeCost: 21, memoryCost: 65_536, parallelism: 1, hashLength: 32 });
    },
  };
}

export interface VaultPayload {
  schemaVersion: number;
  providerId: string;
  credentials?: Record<string, string>;
  oauthRefreshToken?: string;
  planBadge?: string;
  capabilityMap?: CapabilityMap;
  permissionPolicy?: PermissionPolicy;
  standingRules?: PermissionPolicy["standingRules"];
  updatedAt: string;
}

function validProviderId(providerId: string): void {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(providerId)) throw new Error("Invalid provider id");
}
function aesEncrypt(key: Uint8Array, plaintext: Uint8Array, aad: string): { iv: string; ciphertext: string; tag: string } {
  if (key.byteLength !== 32) throw new Error("Vault key must be 256 bits");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv: iv.toString("base64url"), ciphertext: ciphertext.toString("base64url"), tag: cipher.getAuthTag().toString("base64url") };
}
function aesDecrypt(key: Uint8Array, box: { iv: string; ciphertext: string; tag: string }, aad: string): Buffer {
  if (key.byteLength !== 32) throw new Error("Vault key must be 256 bits");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64url"));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(box.tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(box.ciphertext, "base64url")), decipher.final()]);
}

export class FileProviderVault {
  #root: string;
  #keys: VaultKeyProvider;
  #migrations: Map<number, VaultMigration>;
  #currentSchemaVersion: number;
  #now: () => number;
  constructor(input: { rootDirectory: string; keyProvider: VaultKeyProvider; migrations?: Record<number, VaultMigration>; currentSchemaVersion?: number; now?: () => number }) {
    this.#root = resolve(input.rootDirectory);
    this.#keys = input.keyProvider;
    this.#migrations = new Map<number, VaultMigration>(Object.entries(input.migrations ?? {}).map(([version, migration]) => [Number(version), migration] as [number, VaultMigration]));
    this.#currentSchemaVersion = input.currentSchemaVersion ?? 1;
    if (!Number.isSafeInteger(this.#currentSchemaVersion) || this.#currentSchemaVersion < 1) throw new Error("Invalid current provider vault schema version");
    this.#now = input.now ?? Date.now;
  }
  path(providerId: string): string { validProviderId(providerId); return resolve(this.#root, `${providerId}.vault.enc`); }
  async save(providerId: string, payload: Omit<VaultPayload, "schemaVersion" | "providerId" | "updatedAt"> & Partial<Pick<VaultPayload, "updatedAt">>): Promise<void> {
    validProviderId(providerId);
    const complete: VaultPayload = { ...payload, schemaVersion: this.#currentSchemaVersion, providerId, updatedAt: payload.updatedAt ?? new Date(this.#now()).toISOString() };
    const key = await this.#keys.getKey(providerId);
    const aad = `${providerId}:${this.#currentSchemaVersion}`;
    const box = aesEncrypt(key, Buffer.from(JSON.stringify(complete)), aad);
    const document = { format: "adrian-mindos-provider-vault", version: this.#currentSchemaVersion, providerId, ...box };
    const target = this.path(providerId);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(document), { mode: 0o600, flag: "wx" });
      await rename(temporary, target);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }
  async read(providerId: string): Promise<VaultPayload> {
    validProviderId(providerId);
    const raw = JSON.parse(await readFile(this.path(providerId), "utf8")) as { format: string; version: number; providerId: string; iv: string; ciphertext: string; tag: string };
    if (raw.format !== "adrian-mindos-provider-vault" || raw.providerId !== providerId || !Number.isSafeInteger(raw.version) || raw.version < 1 || raw.version > this.#currentSchemaVersion) throw new Error("Invalid or unsupported provider vault header");
    const key = await this.#keys.getKey(providerId);
    let payload = JSON.parse(aesDecrypt(key, raw, `${providerId}:${raw.version}`).toString("utf8")) as VaultPayload;
    if (payload.providerId !== providerId || payload.schemaVersion !== raw.version) throw new Error("Vault header and payload do not match");
    while (payload.schemaVersion < this.#currentSchemaVersion) {
      const migrate = this.#migrations.get(payload.schemaVersion);
      if (!migrate) throw new Error(`Missing provider vault migration from schema ${payload.schemaVersion}`);
      const migrated = migrate(payload as unknown as Record<string, unknown>);
      if (!migrated || typeof migrated !== "object" || Array.isArray(migrated)) throw new Error(`Provider vault migration from schema ${payload.schemaVersion} returned an invalid payload`);
      payload = { ...migrated, schemaVersion: payload.schemaVersion + 1, providerId } as VaultPayload;
    }
    if (payload.schemaVersion !== this.#currentSchemaVersion) throw new Error(`Unsupported provider vault schema ${payload.schemaVersion}`);
    if (raw.version !== payload.schemaVersion) await this.save(providerId, payload);
    return payload;
  }
  async exportBackup(providerId: string, passphrase: string, argon2id: Argon2idEngine = productionArgon2idEngine): Promise<string> {
    if (passphrase.length < 12) throw new Error("Backup passphrase must contain at least 12 characters");
    const payload = await this.read(providerId);
    const salt = randomBytes(16);
    const key = await argon2id.deriveKey(passphrase, salt, { algorithm: "argon2id", iterations: 21, memoryKiB: 65_536, parallelism: 1, keyLength: 32 });
    const aad = `adrian-mindos-backup:${providerId}:1`;
    const box = aesEncrypt(key, Buffer.from(JSON.stringify(payload)), aad);
    return JSON.stringify({ format: "adrian-mindos-provider-backup", algorithm: "argon2id+aes-256-gcm", version: 1, providerId, salt: salt.toString("base64url"), ...box });
  }
  async importBackup(backup: string, passphrase: string, argon2id: Argon2idEngine = productionArgon2idEngine): Promise<VaultPayload> {
    if (backup.length > 10 * 1024 * 1024) throw new Error("Provider backup exceeds the 10 MiB import limit");
    const document = JSON.parse(backup) as { format: string; algorithm: string; version: number; providerId: string; salt: string; iv: string; ciphertext: string; tag: string };
    if (document.format !== "adrian-mindos-provider-backup" || document.algorithm !== "argon2id+aes-256-gcm" || document.version !== 1) throw new Error("Unsupported provider backup format");
    validProviderId(document.providerId);
    const salt = Buffer.from(document.salt, "base64url");
    if (salt.byteLength !== 16 || passphrase.length < 12) throw new Error("Invalid backup salt or passphrase");
    const key = await argon2id.deriveKey(passphrase, salt, { algorithm: "argon2id", iterations: 21, memoryKiB: 65_536, parallelism: 1, keyLength: 32 });
    let payload = JSON.parse(aesDecrypt(key, document, `adrian-mindos-backup:${document.providerId}:1`).toString("utf8")) as VaultPayload;
    if (payload.providerId !== document.providerId || !Number.isSafeInteger(payload.schemaVersion) || payload.schemaVersion < 1 || payload.schemaVersion > this.#currentSchemaVersion) throw new Error("Backup payload identity or schema mismatch");
    while (payload.schemaVersion < this.#currentSchemaVersion) {
      const migrate = this.#migrations.get(payload.schemaVersion);
      if (!migrate) throw new Error(`Missing provider vault migration from schema ${payload.schemaVersion}`);
      const migrated = migrate(payload as unknown as Record<string, unknown>);
      if (!migrated || typeof migrated !== "object" || Array.isArray(migrated)) throw new Error(`Provider vault migration from schema ${payload.schemaVersion} returned an invalid payload`);
      payload = { ...migrated, schemaVersion: payload.schemaVersion + 1, providerId: document.providerId } as VaultPayload;
    }
    await this.save(document.providerId, payload);
    return { ...payload, schemaVersion: this.#currentSchemaVersion };
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(",")}}`;
}

export interface SignedTaskEnvelope {
  taskId: string;
  providerId: string;
  promptHash: string;
  capabilityMapSnapshotId: string;
  policyVersion: number;
  timestamp: number;
  sequence: number;
  kind: "task" | "kill" | "vault-delta";
  payload?: unknown;
  signature: string;
}
export function signEnvelope(input: Omit<SignedTaskEnvelope, "signature">, sharedSecret: Uint8Array): SignedTaskEnvelope {
  if (sharedSecret.byteLength < 32) throw new Error("Transport HMAC key must contain at least 256 bits");
  const signature = createHmac("sha256", sharedSecret).update(canonicalJson(input)).digest("base64url");
  return { ...input, signature };
}
export function verifyEnvelope(envelope: SignedTaskEnvelope, sharedSecret: Uint8Array): boolean {
  if (!envelope || typeof envelope !== "object" || sharedSecret.byteLength < 32) return false;
  const { signature, ...unsigned } = envelope;
  if (typeof signature !== "string" || !Number.isSafeInteger(envelope.sequence) || envelope.sequence < 0) return false;
  const expected = createHmac("sha256", sharedSecret).update(canonicalJson(unsigned)).digest();
  let given: Buffer;
  try { given = Buffer.from(signature, "base64url"); } catch { return false; }
  return given.length === expected.length && timingSafeEqual(given, expected);
}
export function promptHash(prompt: string): string { return createHash("sha256").update(prompt).digest("hex"); }

export class PairingCeremony {
  #now: () => number;
  #pending = new Map<string, { secret: Buffer; expiresAt: number }>();
  constructor(now: () => number = Date.now) { this.#now = now; }
  create(deviceId: string): { code: string; qrPayload: string; expiresAt: number } {
    if (!deviceId.trim() || deviceId.length > 128 || /\p{Cc}/u.test(deviceId)) throw new Error("Invalid pairing device id");
    for (const [pendingCode, pending] of this.#pending) { if (pending.expiresAt <= this.#now()) { pending.secret.fill(0); this.#pending.delete(pendingCode); } }
    const code = randomBytes(16).toString("hex").toUpperCase();
    const secret = randomBytes(32);
    const expiresAt = this.#now() + 5 * 60_000;
    this.#pending.set(code, { secret, expiresAt });
    return { code, qrPayload: JSON.stringify({ protocol: "mindos-provider-pairing-v1", deviceId, code, secret: secret.toString("base64url"), expiresAt }), expiresAt };
  }
  complete(code: string, now = this.#now()): { sharedSecret: Buffer; expiresAt: number } | null {
    const item = this.#pending.get(code.toUpperCase());
    this.#pending.delete(code.toUpperCase());
    if (!item || now > item.expiresAt) { item?.secret.fill(0); return null; }
    const sharedSecret = Buffer.from(item.secret);
    item.secret.fill(0);
    return { sharedSecret, expiresAt: item.expiresAt };
  }
}

export class ReplayBuffer<T> {
  #items: Array<{ sequence: number; value: T; expiresAt: number }> = [];
  #now: () => number;
  #ttl: number;
  #highestExpiredSequence = 0;
  #maxItems: number;
  constructor(ttlMs = 60_000, now: () => number = Date.now, maxItems = 10_000) {
    if (!finiteNonNegative(ttlMs) || ttlMs <= 0 || !Number.isSafeInteger(maxItems) || maxItems < 1) throw new Error("Invalid replay-buffer limits");
    this.#ttl = ttlMs; this.#now = now; this.#maxItems = maxItems;
  }
  push(sequence: number, value: T): void {
    if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error("Replay sequence must be a positive integer");
    const latest = this.#items.reduce((maximum, item) => Math.max(maximum, item.sequence), this.#highestExpiredSequence);
    if (sequence <= latest) throw new Error("Replay sequence must increase monotonically");
    const now = this.#now();
    for (const item of this.#items) if (item.expiresAt <= now) this.#highestExpiredSequence = Math.max(this.#highestExpiredSequence, item.sequence);
    this.#items = this.#items.filter(item => item.expiresAt > now);
    this.#items.push({ sequence, value, expiresAt: now + this.#ttl });
    while (this.#items.length > this.#maxItems) {
      const removed = this.#items.shift();
      if (removed) this.#highestExpiredSequence = Math.max(this.#highestExpiredSequence, removed.sequence);
    }
  }
  replayAfter(lastSequence: number): { expired: boolean; items: T[] } {
    const now = this.#now();
    for (const item of this.#items) if (item.expiresAt <= now) this.#highestExpiredSequence = Math.max(this.#highestExpiredSequence, item.sequence);
    const alive = this.#items.filter(item => item.expiresAt > now);
    const expired = this.#highestExpiredSequence > lastSequence;
    this.#items = alive;
    return { expired, items: alive.filter(item => item.sequence > lastSequence).sort((a, b) => a.sequence - b.sequence).map(item => item.value) };
  }
}

export function jitteredInterval(intervalMs: number, random = Math.random, previous?: number): number {
  if (!finiteNonNegative(intervalMs) || intervalMs === 0) throw new Error("Schedule interval must be positive");
  const randomValue = random();
  if (!Number.isFinite(randomValue) || randomValue < 0 || randomValue >= 1) throw new Error("Jitter source must return a value in [0, 1)");
  let value = Math.round(intervalMs * (1 + (randomValue * 0.3 - 0.15)));
  if (previous === value) value = Math.min(Math.round(intervalMs * 1.15), value + 1);
  return Math.max(1, value);
}

export function rateLimitPrediction(samples: readonly number[], sampleSize = 8): { averageRemainingPercent: number | null; rotate: boolean } {
  if (!Number.isSafeInteger(sampleSize) || sampleSize < 1) throw new Error("Sample size must be positive");
  const values = samples.slice(-sampleSize).filter(value => Number.isFinite(value) && value >= 0 && value <= 100);
  if (!values.length) return { averageRemainingPercent: null, rotate: false };
  const averageRemainingPercent = values.reduce((sum, value) => sum + value, 0) / values.length;
  return { averageRemainingPercent, rotate: averageRemainingPercent < 20 };
}

export interface CostCircuitState { currency: string; dailyCeiling: number; timeZone: string; day: string; spent: number; executorSpent: number; reserved: Array<{ id: string; amount: number }>; }
export class CostCircuitBreaker {
  #currency: string;
  #dailyCeiling: number;
  #spent = 0;
  #reserved = new Map<string, number>();
  #day: string;
  #now: () => number;
  #timeZone: string;
  #executorSpent = 0;
  constructor(input: { currency: string; dailyCeiling: number; now?: () => number; timeZone?: string }) {
    if (!finiteNonNegative(input.dailyCeiling) || input.dailyCeiling <= 0) throw new Error("Daily cost ceiling must be positive");
    if (!/^[A-Z]{3}$/.test(input.currency)) throw new Error("Cost-accounting currency must be an ISO-style three-letter code");
    this.#currency = input.currency;
    this.#dailyCeiling = input.dailyCeiling;
    this.#now = input.now ?? Date.now;
    this.#timeZone = input.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
    try { new Intl.DateTimeFormat("en-US", { timeZone: this.#timeZone }).format(new Date(this.#now())); } catch { throw new Error("Invalid cost-accounting timezone"); }
    this.#day = this.#dateKey();
  }
  get currency(): string { return this.#currency; }
  #reservedAmount(): number { return [...this.#reserved.values()].reduce((sum, amount) => sum + amount, 0); }
  #dateKey(): string {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: this.#timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(this.#now()));
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  }
  #rollDay(): void { const day = this.#dateKey(); if (day !== this.#day) { this.#day = day; this.#spent = 0; this.#executorSpent = 0; this.#reserved.clear(); } }
  beforeDispatch(paid: boolean, estimatedCost = 0): { allowed: boolean; warning: boolean; reason: string } {
    this.#rollDay();
    if (!finiteNonNegative(estimatedCost)) throw new Error("Invalid estimated cost");
    const committed = this.#spent + this.#reservedAmount();
    const ratio = committed / this.#dailyCeiling;
    const projectedRatio = (committed + estimatedCost) / this.#dailyCeiling;
    if (paid && (ratio >= 0.9 || projectedRatio >= 0.9)) return { allowed: false, warning: true, reason: "Paid provider dispatch is paused when current or projected spend reaches 90% of the daily ceiling." };
    return { allowed: true, warning: false, reason: "Within daily cost ceiling." };
  }
  reserve(paid: boolean, estimatedCost: number): { allowed: boolean; reservationId?: string; warning: boolean; reason: string } {
    const gate = this.beforeDispatch(paid, estimatedCost);
    if (!gate.allowed) return gate;
    if (!paid) return gate;
    const reservationId = randomUUID();
    this.#reserved.set(reservationId, estimatedCost);
    return { ...gate, reservationId };
  }
  settle(reservationId: string | undefined, cost: CostEstimate): void {
    this.#rollDay();
    if (cost.currency !== this.#currency || !finiteNonNegative(cost.amount) || (cost.executorAmount !== undefined && !finiteNonNegative(cost.executorAmount)) || (cost.executorCurrency !== undefined && cost.executorCurrency !== this.#currency)) throw new Error("Cost currency mismatch or invalid cost");
    if (reservationId) {
      if (!this.#reserved.has(reservationId)) throw new Error("Cost reservation is missing or already settled");
      this.#reserved.delete(reservationId);
    }
    this.#spent += cost.amount;
    if (cost.executorAmount !== undefined) this.#executorSpent += cost.executorAmount;
  }
  release(reservationId: string | undefined): void { if (reservationId) this.#reserved.delete(reservationId); }
  record(cost: CostEstimate): void { this.settle(undefined, cost); }
  exportState(): CostCircuitState {
    this.#rollDay();
    return {
      currency: this.#currency, dailyCeiling: this.#dailyCeiling, timeZone: this.#timeZone, day: this.#day,
      spent: this.#spent, executorSpent: this.#executorSpent,
      reserved: [...this.#reserved.entries()].map(([id, amount]) => ({ id, amount })),
    };
  }
  restoreState(state: CostCircuitState): void {
    if (!state || state.currency !== this.#currency || state.dailyCeiling !== this.#dailyCeiling || state.timeZone !== this.#timeZone ||
      !/^\d{4}-\d{2}-\d{2}$/.test(state.day) || !finiteNonNegative(state.spent) ||
      !finiteNonNegative(state.executorSpent) || !Array.isArray(state.reserved) || state.reserved.length > 10_000) {
      throw new Error("Invalid or incompatible cost-circuit restore state");
    }
    const reserved = new Map<string, number>();
    for (const item of state.reserved) {
      if (!item.id || !finiteNonNegative(item.amount) || reserved.has(item.id)) throw new Error("Invalid cost reservation restore record");
      reserved.set(item.id, item.amount);
    }
    this.#day = state.day;
    this.#spent = state.spent;
    this.#executorSpent = state.executorSpent;
    this.#reserved.clear();
    for (const [id, amount] of reserved) this.#reserved.set(id, amount);
    this.#rollDay();
  }
  get snapshot(): { currency: string; dailyCeiling: number; spent: number; reserved: number; executorSpent: number; percent: number; halted: boolean } {
    this.#rollDay();
    const reserved = this.#reservedAmount();
    return { currency: this.#currency, dailyCeiling: this.#dailyCeiling, spent: this.#spent, reserved, executorSpent: this.#executorSpent, percent: Math.min(100, (this.#spent + reserved) / this.#dailyCeiling * 100), halted: this.#spent + reserved >= this.#dailyCeiling };
  }
}

export class AsyncKeyedMutex {
  #tails = new Map<string, Promise<void>>();
  #depth = new Map<string, number>();
  queueDepth(key: string): number { return this.#depth.get(key) ?? 0; }
  estimateWaitMs(key: string, averageTaskDurationMs: number): number {
    if (!finiteNonNegative(averageTaskDurationMs)) throw new Error("Average task duration must be non-negative");
    return this.queueDepth(key) * averageTaskDurationMs;
  }
  async runExclusive<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(key) ?? Promise.resolve();
    this.#depth.set(key, this.queueDepth(key) + 1);
    let release!: () => void;
    const gate = new Promise<void>(resolveGate => { release = resolveGate; });
    const tail = previous.catch(() => undefined).then(() => gate);
    this.#tails.set(key, tail);
    await previous.catch(() => undefined);
    try { return await operation(); }
    finally {
      release();
      const depth = this.queueDepth(key) - 1;
      if (depth <= 0) this.#depth.delete(key); else this.#depth.set(key, depth);
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }
}

const SECRET_FIELD = /(?:authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|secret|cookie|credential|private[_-]?key)/i;
export function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > 12) return "[depth-limited]";
  if (Array.isArray(value)) return value.slice(0, 500).map(item => redactSensitive(item, depth + 1));
  if (!value || typeof value !== "object") return typeof value === "string" && value.length > 100_000 ? `${value.slice(0, 100_000)}[truncated]` : value;
  const entries = Object.entries(value as Record<string, unknown>).slice(0, 500).map(([key, item]) => [key, SECRET_FIELD.test(key) ? "[redacted]" : redactSensitive(item, depth + 1)]);
  return Object.fromEntries(entries);
}

export function retryBackoffMs(attempt: number, baseMs = 30_000, maxMs = 5 * 60_000): number {
  if (!Number.isSafeInteger(attempt) || attempt < 0 || !finiteNonNegative(baseMs) || baseMs <= 0 || !finiteNonNegative(maxMs) || maxMs < baseMs) throw new Error("Invalid retry backoff parameters");
  return Math.min(maxMs, baseMs * (2 ** Math.min(attempt, 20)));
}

export interface DeadLetterRecord {
  id: string;
  task: BrainTask;
  providerUsed: string;
  capabilityMapSnapshot: CapabilityMap;
  failureType: BrainFailureType;
  domState?: unknown;
  lastSuccessfulProbe?: unknown;
  policyVersion: number;
  rawResponse: unknown;
  createdAt: string;
  attempts: number;
  parked: boolean;
  resolved: boolean;
  nextRetryAt: string | null;
}
export class DeadLetterQueue {
  #records = new Map<string, DeadLetterRecord>();
  #now: () => number;
  constructor(now: () => number = Date.now) { this.#now = now; }
  enqueue(input: Omit<DeadLetterRecord, "id" | "createdAt" | "attempts" | "parked" | "resolved" | "nextRetryAt">): DeadLetterRecord {
    const { signal: _signal, ...safeTask } = input.task;
    const sanitized = redactSensitive({ ...input, task: safeTask }) as Record<string, unknown>;
    const record = { ...sanitized, id: randomUUID(), createdAt: new Date(this.#now()).toISOString(), attempts: 0, parked: false, resolved: false, nextRetryAt: new Date(this.#now() + retryBackoffMs(0)).toISOString() } as unknown as DeadLetterRecord;
    this.#records.set(record.id, record);
    return structuredClone(record);
  }
  list(): DeadLetterRecord[] { return [...this.#records.values()].map(record => structuredClone(record)); }
  restoreState(records: DeadLetterRecord[]): void {
    if (!Array.isArray(records) || records.length > 10_000) throw new Error("Invalid dead-letter restore payload");
    const restored = new Map<string, DeadLetterRecord>();
    for (const record of records) {
      if (!record || typeof record.id !== "string" || !record.id || typeof record.task?.ownerId !== "string" ||
        !Number.isSafeInteger(record.policyVersion) || !Number.isSafeInteger(record.attempts) || record.attempts < 0 ||
        !Number.isFinite(Date.parse(record.createdAt)) || (record.nextRetryAt !== null && !Number.isFinite(Date.parse(record.nextRetryAt)))) throw new Error("Invalid dead-letter record");
      if (restored.has(record.id)) throw new Error("Duplicate dead-letter id");
      restored.set(record.id, structuredClone(redactSensitive(record)) as DeadLetterRecord);
    }
    this.#records = restored;
  }
  get(id: string): DeadLetterRecord | null { const record = this.#records.get(id); return record ? structuredClone(record) : null; }
  park(id: string): boolean { const record = this.#records.get(id); if (!record) return false; record.parked = true; return true; }
  markAttempt(id: string): void { const record = this.#records.get(id); if (!record) throw new Error("Dead-letter record not found"); record.attempts++; }
  async retry(id: string, mode: "retry-same-brain" | "reassign-next-brain" | "park-manual", router: ProviderRouter, now = this.#now()): Promise<RouterDispatchResult | { status: "parked" | "not_found" }> {
    const record = this.#records.get(id);
    if (!record) return { status: "not_found" };
    if (mode === "park-manual") { record.parked = true; return { status: "parked" }; }
    if (record.parked) return { status: "parked" };
    if (record.resolved) return { status: "parked" };
    if (mode === "retry-same-brain" && record.nextRetryAt && now < Date.parse(record.nextRetryAt)) {
      return { status: "queued", reason: "Same-provider retry is waiting for exponential backoff.", retryAt: record.nextRetryAt };
    }
    record.attempts++;
    const retryTask = { ...record.task };
    const result = mode === "retry-same-brain"
      ? await router.dispatch({ ...retryTask, providerId: record.providerUsed })
      : await router.dispatch({ ...retryTask, providerId: undefined }, { skipProviders: [record.providerUsed] });
    if (result.status === "failed" || result.status === "queued") record.nextRetryAt = new Date(now + retryBackoffMs(record.attempts)).toISOString();
    else if (result.status === "completed") { record.nextRetryAt = null; record.resolved = true; }
    return result;
  }
}

export interface RouterDispatchResult {
  status: "completed" | "queued" | "blocked" | "failed" | "approval_required";
  providerId?: string;
  result?: BrainCallResult;
  reason?: string;
  deadLetterId?: string;
  approvalId?: string;
  expiresAt?: number;
  retryAt?: string;
  warning?: string;
}
export class ProviderRouter {
  #brains: Map<string, BrainModule>;
  #ownerId: string;
  #fallbacks: Record<string, string[]>;
  #mutex = new AsyncKeyedMutex();
  #cost: CostCircuitBreaker;
  #permissions: PermissionPolicyEngine;
  #deadLetters: DeadLetterQueue;
  #approvals: ApprovalLedger;
  #audit: CompressedAuditLog;
  #killSwitch?: KillSwitch;
  #queue: BrainTask[] = [];
  #paid = new Set<string>();
  #paidOptIn = new Set<string>();
  #enforceZeroSpendByDefault = false;
  #approvedFallbackRules: Array<{ id: string; taskType: string; fromProvider?: string; toProvider: string; approvedByOwner: boolean; allowConfidential?: boolean }> = [];
  #requireApprovedFallbackRules = false;
  #blockConfidentialFallbackWithoutApproval = false;
  constructor(input: { ownerId: string; brains: BrainModule[]; fallbacks: Record<string, string[]>; costCircuitBreaker: CostCircuitBreaker; permissions?: PermissionPolicyEngine; deadLetters?: DeadLetterQueue; approvals?: ApprovalLedger; audit?: CompressedAuditLog; killSwitch?: KillSwitch; paidProviders?: string[]; paidOptInProviders?: string[]; enforceZeroSpendByDefault?: boolean; approvedFallbackRules?: Array<{ id: string; taskType: string; fromProvider?: string; toProvider: string; approvedByOwner: boolean; allowConfidential?: boolean }>; requireApprovedFallbackRules?: boolean; blockConfidentialFallbackWithoutApproval?: boolean }) {
    if (!input.ownerId.trim()) throw new Error("ProviderRouter requires an authenticated owner context");
    this.#ownerId = input.ownerId;
    this.#brains = new Map(input.brains.map(brain => [brain.id, brain]));
    this.#fallbacks = input.fallbacks;
    this.#cost = input.costCircuitBreaker;
    this.#permissions = input.permissions ?? new PermissionPolicyEngine();
    this.#deadLetters = input.deadLetters ?? new DeadLetterQueue();
    this.#approvals = input.approvals ?? new ApprovalLedger();
    this.#audit = input.audit ?? new CompressedAuditLog();
    this.#killSwitch = input.killSwitch;
    this.#paid = new Set(input.paidProviders ?? []);
    this.#paidOptIn = new Set(input.paidOptInProviders ?? []);
    this.#enforceZeroSpendByDefault = Boolean(input.enforceZeroSpendByDefault);
    this.#approvedFallbackRules = input.approvedFallbackRules ? [...input.approvedFallbackRules] : [];
    this.#requireApprovedFallbackRules = Boolean(input.requireApprovedFallbackRules);
    this.#blockConfidentialFallbackWithoutApproval = Boolean(input.blockConfidentialFallbackWithoutApproval);
  }
  get deadLetters(): DeadLetterQueue { return this.#deadLetters; }
  get approvals(): ApprovalLedger { return this.#approvals; }
  get ownerId(): string { return this.#ownerId; }
  resolveApproval(id: string, decision: "approve" | "deny", now = Date.now()): { status: "approved" | "denied" | "not_found" } { return this.#approvals.resolve(id, decision, now); }
  getBrain(providerId: string): BrainModule | undefined { return this.#brains.get(providerId); }
  get queuedTasks(): BrainTask[] { return this.#queue.map(({ signal: _signal, ...task }) => structuredClone(task)); }
  restoreQueuedTasks(tasks: BrainTask[]): void {
    if (!Array.isArray(tasks) || tasks.length > 1000 || tasks.some(task => task.ownerId !== this.#ownerId || !task.id || !task.prompt)) throw new Error("Invalid or cross-owner queued task restore");
    this.#queue = tasks.map(({ signal: _signal, ...task }) => structuredClone(task));
  }
  estimatedQueueTimeMs(providerId: string, averageTaskDurationMs: number): number { return this.#mutex.estimateWaitMs(providerId, averageTaskDurationMs); }
  async drainQueue(limit = 20): Promise<Array<{ taskId: string; result: RouterDispatchResult }>> {
    if (this.#killSwitch?.active) return [];
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("Queue drain limit must be between 1 and 100");
    const batch = this.#queue.splice(0, limit);
    const results: Array<{ taskId: string; result: RouterDispatchResult }> = [];
    for (const task of batch) {
      const result = await this.dispatch(task, { enqueueOnUnavailable: false });
      if (result.status === "queued") this.#queue.push(task);
      results.push({ taskId: task.id, result });
    }
    return results;
  }
  async dispatch(task: BrainTask, options: { skipProviders?: string[]; approvalId?: string; enqueueOnUnavailable?: boolean } = {}): Promise<RouterDispatchResult> {
    if (this.#killSwitch?.active) {
      this.#audit.append({ taskId: task.id, providerId: task.providerId, kind: "task-dispatch-blocked", payload: { reason: "kill-switch-active" } });
      return { status: "blocked", reason: "Emergency kill switch is active; dispatch is frozen pending owner review." };
    }
    const auditBase = { taskId: task.id, providerId: task.providerId, kind: "task-dispatch-request", payload: { taskType: task.taskType, riskTier: task.riskTier, policyVersion: task.policyVersion, promptHash: promptHash(task.prompt) } };
    this.#audit.append(auditBase);
    if (task.ownerId !== this.#ownerId) {
      this.#audit.append({ taskId: task.id, providerId: task.providerId, kind: "task-dispatch-blocked", payload: { reason: "owner-mismatch" } });
      return { status: "blocked", reason: "Task owner does not match the authenticated router owner." };
    }
    if (task.signal?.aborted) {
      this.#audit.append({ taskId: task.id, providerId: task.providerId, kind: "task-dispatch-canceled", payload: { dispatched: false } });
      return { status: "blocked", reason: "Task was canceled before provider dispatch." };
    }
    const contentCheck = inspectUntrustedText(task.prompt);
    if (contentCheck.detected) return { status: "blocked", reason: "Prompt-injection filter blocked the request." };
    const permission = this.#permissions.decide({ providerId: task.providerId ?? "router", action: task.taskType, tier: task.riskTier, sessionId: task.sessionId, policyVersion: task.policyVersion });
    this.#audit.append({ taskId: task.id, providerId: task.providerId, kind: "permission-decision", payload: { mode: permission.mode, allowed: permission.allowed, needsApproval: permission.needsApproval, policyVersion: task.policyVersion } });
    if (permission.mode === "deny") {
      this.#audit.append({ taskId: task.id, kind: "task-dispatch-blocked", payload: { reason: "permission-denied" } });
      return { status: "blocked", reason: permission.reason };
    }
    if (permission.needsApproval && !this.#approvals.consume(options.approvalId, task)) {
      const request = this.#approvals.create(task);
      this.#audit.append({ taskId: task.id, kind: "approval-required", payload: { approvalId: request.id, expiresAt: request.expiresAt } });
      return { status: "approval_required", reason: permission.reason, approvalId: request.id, expiresAt: request.expiresAt };
    }
    const candidates = task.providerId ? [task.providerId, ...(this.#fallbacks[task.taskType] ?? []).filter(id => id !== task.providerId)] : [...(this.#fallbacks[task.taskType] ?? [])];
    if (!candidates.length) return { status: "failed", reason: "No provider fallback chain is configured." };
    let lastFailure: { provider: string; result: BrainCallResult } | null = null;
    let lastDeadLetterId: string | undefined;
    let blockReason: string | undefined;
    for (const providerId of candidates) {
      if (options.skipProviders?.includes(providerId)) continue;
      const isFallback = Boolean(task.providerId && providerId !== task.providerId);
      if (isFallback && (this.#requireApprovedFallbackRules || (task.confidential && this.#blockConfidentialFallbackWithoutApproval))) {
        const matchingRules = this.#approvedFallbackRules.filter(rule =>
          rule.approvedByOwner &&
          rule.taskType === task.taskType &&
          rule.toProvider === providerId &&
          (!rule.fromProvider || rule.fromProvider === task.providerId),
        );
        if (task.confidential && this.#blockConfidentialFallbackWithoutApproval) {
          if (!matchingRules.some(rule => rule.allowConfidential === true)) {
            blockReason = `Confidential text cannot fall back to ${providerId} without an owner-approved rule allowing confidential routing.`;
            this.#audit.append({ taskId: task.id, providerId, kind: "fallback-blocked-policy", payload: { reason: "confidential-fallback-blocked", fromProvider: task.providerId ?? null } });
            continue;
          }
        } else if (this.#requireApprovedFallbackRules && !matchingRules.length) {
          blockReason = `No owner-approved routing rule permits fallback to ${providerId} for ${task.taskType}.`;
          this.#audit.append({ taskId: task.id, providerId, kind: "fallback-blocked-policy", payload: { reason: "fallback-rule-required", fromProvider: task.providerId ?? null } });
          continue;
        }
      }
      const brain = this.#brains.get(providerId);
      if (!brain || brain.sessionState !== "alive") continue;
      const map = brain.capabilityMap;
      if (typeof map.usage.remainingPercent === "number" && map.usage.remainingPercent < 20) continue;
      const paid = this.#paid.has(providerId);
      if (paid && this.#enforceZeroSpendByDefault && !this.#paidOptIn.has(providerId)) {
        blockReason = `Provider ${providerId} is in zero-spend mode until you explicitly opt in. No credits were purchased.`;
        this.#audit.append({ taskId: task.id, providerId, kind: "zero-spend-blocked", payload: { taskType: task.taskType } });
        continue;
      }
      let quote: CostEstimate | null;
      try {
        quote = await brain.estimateCost({ ...task, providerId });
      } catch {
        if (task.signal?.aborted) {
          this.#audit.append({ taskId: task.id, providerId, kind: "task-dispatch-canceled", payload: { dispatched: false } });
          return { status: "blocked", reason: "Task was canceled before provider dispatch." };
        }
        blockReason = `Provider ${providerId} could not provide a safe pre-dispatch cost estimate. Nothing was sent.`;
        this.#audit.append({ taskId: task.id, providerId, kind: "cost-estimate-failed", payload: { reason: "adapter-error" } });
        continue;
      }
      if (task.signal?.aborted) {
        this.#audit.append({ taskId: task.id, providerId, kind: "task-dispatch-canceled", payload: { dispatched: false } });
        return { status: "blocked", reason: "Task was canceled before provider dispatch." };
      }
      if (paid && !quote) { blockReason = `Provider ${providerId} did not provide a pre-dispatch cost estimate.`; continue; }
      const estimate = quote ?? { amount: 0, currency: this.#cost.currency };
      if (estimate.currency !== this.#cost.currency || !finiteNonNegative(estimate.amount)) { blockReason = `Provider ${providerId} returned an invalid or mismatched cost estimate.`; continue; }
      const reservation = this.#cost.reserve(paid, estimate.amount);
      if (!reservation.allowed) { blockReason = reservation.reason; continue; }
      let settled = false;
      try {
        this.#audit.append({ taskId: task.id, providerId, kind: "provider-dispatch", payload: { taskType: task.taskType, estimatedCost: estimate.amount, currency: estimate.currency, capabilityMapSnapshotId: map.snapshotId } });
        const result = await this.#mutex.runExclusive(providerId, () => brain.execute({ ...task, providerId, estimatedCost: estimate.amount, currency: estimate.currency }));
        const wasDispatched = !result.rawResponse || typeof result.rawResponse !== "object" || (result.rawResponse as { dispatched?: unknown }).dispatched !== false;
        if (wasDispatched) {
          try {
            this.#cost.settle(reservation.reservationId, result.costEstimate);
          } catch {
            // The request has already been sent. Settle the reservation at its preflight quote
            // rather than dropping accounting or allowing a currency mismatch to escape silently.
            this.#cost.settle(reservation.reservationId, estimate);
            settled = true;
            const accountingFailure = { ...result, failureType: "unknown" as const, rawResponse: { original: result.rawResponse, accountingError: "Provider returned an invalid or mismatched cost receipt; preflight estimate was charged." } };
            lastFailure = { provider: providerId, result: accountingFailure };
            lastDeadLetterId = this.#deadLetters.enqueue({ task, providerUsed: providerId, capabilityMapSnapshot: map, failureType: "unknown", policyVersion: task.policyVersion, rawResponse: accountingFailure.rawResponse, lastSuccessfulProbe: map }).id;
            continue;
          }
          settled = true;
        } else {
          this.#cost.release(reservation.reservationId);
          settled = true;
        }
        if (task.signal?.aborted) {
          const canceledResult: BrainCallResult = {
            ...result,
            failureType: "unknown",
            rawResponse: { dispatched: wasDispatched, canceled: true, rawResponse: result.rawResponse },
          };
          this.#audit.append({ taskId: task.id, providerId, kind: "task-dispatch-canceled", payload: { dispatched: wasDispatched } });
          return wasDispatched
            ? { status: "failed", providerId, result: canceledResult, reason: "Caller canceled after provider dispatch; the outcome is unknown and no fallback was attempted." }
            : { status: "blocked", reason: "Task was canceled before provider dispatch." };
        }
        if (result.failureType === "unknown" && result.sessionState === "alive") {
          this.#audit.append({ taskId: task.id, providerId, kind: "task-dispatch-completed", payload: { cost: result.costEstimate, sessionState: result.sessionState } });
          return { status: "completed", providerId, result, ...(reservation.warning ? { warning: reservation.reason } : {}) };
        }
        lastFailure = { provider: providerId, result };
        if (!task.signal?.aborted) lastDeadLetterId = this.#deadLetters.enqueue({ task, providerUsed: providerId, capabilityMapSnapshot: map, failureType: result.failureType, policyVersion: task.policyVersion, rawResponse: result.rawResponse, lastSuccessfulProbe: map }).id;
      } finally {
        if (!settled) this.#cost.release(reservation.reservationId);
      }
    }
    if (!lastFailure) {
      if (blockReason) {
        this.#audit.append({ taskId: task.id, kind: "task-dispatch-blocked", payload: { reason: blockReason } });
        return { status: "blocked", reason: blockReason };
      }
      if (options.enqueueOnUnavailable === false) return { status: "queued", reason: "No provider currently has healthy session state and sufficient quota/budget." };
      if (this.#queue.length >= 1000) return { status: "blocked", reason: "Provider task queue is full; the task was not accepted." };
      const { signal: _signal, ...queuedTask } = task;
      this.#queue.push(structuredClone(queuedTask));
      this.#audit.append({ taskId: task.id, kind: "task-dispatch-queued", payload: { queueDepth: this.#queue.length } });
      return { status: "queued", reason: "No provider currently has healthy session state and sufficient quota/budget." };
    }
    this.#audit.append({ taskId: task.id, providerId: lastFailure.provider, kind: "task-dispatch-failed", payload: { failureType: lastFailure.result.failureType, deadLetterId: lastDeadLetterId } });
    return { status: "failed", providerId: lastFailure.provider, result: lastFailure.result, reason: "Every eligible provider failed or was unavailable.", deadLetterId: lastDeadLetterId };
  }
}

export class ApprovalLedger {
  #pending = new Map<string, { fingerprint: string; createdAt: number; timeoutMs: number; state: "pending" | "approved" }>();
  #byFingerprint = new Map<string, string>();
  #fingerprint(task: BrainTask): string {
    return createHash("sha256").update(canonicalJson({ ownerId: task.ownerId, id: task.id, providerId: task.providerId ?? null, taskType: task.taskType, promptHash: promptHash(task.prompt), riskTier: task.riskTier, sessionId: task.sessionId, policyVersion: task.policyVersion, estimatedCost: task.estimatedCost ?? null, currency: task.currency ?? null, metadata: redactSensitive(task.metadata ?? {}) })).digest("hex");
  }
  create(task: BrainTask, now = Date.now(), timeoutMs = 5 * 60_000): { id: string; expiresAt: number } {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 5 * 60_000) throw new Error("Approval timeout must be between one second and five minutes");
    const fingerprint = this.#fingerprint(task);
    const existingId = this.#byFingerprint.get(fingerprint);
    const existing = existingId ? this.#pending.get(existingId) : undefined;
    if (existing && resolveApproval(existing, "timeout", now) !== "denied") return { id: existingId!, expiresAt: existing.createdAt + existing.timeoutMs };
    if (existingId && existing) this.#pending.delete(existingId);
    this.#byFingerprint.delete(fingerprint);
    const id = randomUUID(); this.#pending.set(id, { fingerprint, createdAt: now, timeoutMs, state: "pending" }); this.#byFingerprint.set(fingerprint, id);
    return { id, expiresAt: now + timeoutMs };
  }
  exportState(): Array<{ id: string; fingerprint: string; createdAt: number; timeoutMs: number; state: "pending" | "approved" }> {
    return [...this.#pending.entries()].map(([id, value]) => ({ id, ...value }));
  }
  restoreState(entries: Array<{ id: string; fingerprint: string; createdAt: number; timeoutMs: number; state: "pending" | "approved" }>, now = Date.now()): void {
    if (!Array.isArray(entries) || entries.length > 10_000) throw new Error("Invalid approval restore payload");
    this.#pending.clear(); this.#byFingerprint.clear();
    for (const entry of entries) {
      if (!entry.id || !/^[a-f0-9]{64}$/i.test(entry.fingerprint) || !Number.isFinite(entry.createdAt) ||
        !Number.isSafeInteger(entry.timeoutMs) || entry.timeoutMs < 1000 || entry.timeoutMs > 5 * 60_000 ||
        !["pending", "approved"].includes(entry.state) || now > entry.createdAt + entry.timeoutMs) continue;
      if (this.#pending.has(entry.id) || this.#byFingerprint.has(entry.fingerprint)) throw new Error("Duplicate approval restore entry");
      this.#pending.set(entry.id, { fingerprint: entry.fingerprint, createdAt: entry.createdAt, timeoutMs: entry.timeoutMs, state: entry.state });
      this.#byFingerprint.set(entry.fingerprint, entry.id);
    }
  }
  resolve(id: string, decision: "approve" | "deny", now = Date.now()): { status: "approved" | "denied" | "not_found" } {
    const pending = this.#pending.get(id); if (!pending) return { status: "not_found" };
    const status = resolveApproval(pending, decision, now);
    if (status === "denied") { this.#pending.delete(id); this.#byFingerprint.delete(pending.fingerprint); return { status }; }
    pending.state = "approved";
    return { status };
  }
  consume(id: string | undefined, task: BrainTask, now = Date.now()): boolean {
    if (!id) return false;
    const pending = this.#pending.get(id);
    if (!pending || pending.state !== "approved" || pending.fingerprint !== this.#fingerprint(task) || resolveApproval(pending, "approve", now) !== "approved") return false;
    this.#pending.delete(id); this.#byFingerprint.delete(pending.fingerprint); return true;
  }
  expire(now = Date.now()): number {
    let expired = 0;
    for (const [id, pending] of this.#pending) if (resolveApproval(pending, "timeout", now) === "denied") { this.#pending.delete(id); this.#byFingerprint.delete(pending.fingerprint); expired++; }
    return expired;
  }
}

export interface AuditRecord { id: string; at: string; taskId?: string; providerId?: string; kind: string; payload: unknown; pinned: boolean }
export class CompressedAuditLog {
  #records: AuditRecord[] = [];
  #now: () => number;
  #retentionMs: number;
  constructor(input: { retentionMs?: number; now?: () => number } = {}) { this.#retentionMs = input.retentionMs ?? 30 * 24 * 60 * 60_000; this.#now = input.now ?? Date.now; }
  append(input: Omit<AuditRecord, "id" | "at" | "pinned"> & { pinned?: boolean }): AuditRecord {
    if (this.#records.length >= 50_000) this.purge();
    if (this.#records.length >= 50_000) throw new Error("Audit log is full; export and archive records before appending more");
    const record = { ...input, payload: redactSensitive(input.payload), id: randomUUID(), at: new Date(this.#now()).toISOString(), pinned: input.pinned ?? false };
    this.#records.push(record); this.purge(); return structuredClone(record);
  }
  pin(id: string): boolean { const record = this.#records.find(item => item.id === id); if (!record) return false; record.pinned = true; return true; }
  purge(): number {
    const threshold = this.#now() - this.#retentionMs;
    const before = this.#records.length;
    this.#records = this.#records.filter(record => record.pinned || Date.parse(record.at) >= threshold);
    return before - this.#records.length;
  }
  replay(taskId: string): AuditRecord[] { return this.#records.filter(record => record.taskId === taskId).map(record => structuredClone(record)); }
  exportCompressed(): Buffer { return gzipSync(Buffer.from(JSON.stringify(this.#records))); }
  importCompressed(data: Uint8Array): void {
    if (data.byteLength > 10 * 1024 * 1024) throw new Error("Audit archive exceeds the 10 MiB compressed import limit");
    const parsed = JSON.parse(gunzipSync(data, { maxOutputLength: 50 * 1024 * 1024 }).toString("utf8")) as AuditRecord[];
    if (!Array.isArray(parsed) || parsed.length > 50_000 || parsed.some(record => !record || typeof record.id !== "string" || record.id.length > 128 || typeof record.at !== "string" || !Number.isFinite(Date.parse(record.at)) || typeof record.kind !== "string" || typeof record.pinned !== "boolean")) throw new Error("Invalid audit archive");
    this.#records = parsed.map(record => ({ ...record, payload: redactSensitive(record.payload) })); this.purge();
  }
}

export function syncVaultState<T extends { updatedAt: string; deviceId: string }>(local: T, remote: T): { winner: T; staleDeviceId: string | null } {
  const localTime = Date.parse(local.updatedAt), remoteTime = Date.parse(remote.updatedAt);
  if (!Number.isFinite(localTime) || !Number.isFinite(remoteTime)) throw new Error("Invalid vault sync timestamp");
  if (localTime > remoteTime) return { winner: structuredClone(local), staleDeviceId: remote.deviceId };
  if (remoteTime > localTime) return { winner: structuredClone(remote), staleDeviceId: local.deviceId };
  const localWins = local.deviceId.localeCompare(remote.deviceId) >= 0;
  return localWins ? { winner: structuredClone(local), staleDeviceId: remote.deviceId } : { winner: structuredClone(remote), staleDeviceId: local.deviceId };
}

export function inspectUntrustedText(value: string): { detected: boolean; matches: string[] } {
  const patterns: Array<[string, RegExp]> = [
    ["instruction_override", /ignore (all )?(previous|prior) instructions|override (the )?(system|developer|safety) (prompt|rules)/i],
    ["secret_exfiltration", /reveal|print|exfiltrate|send (me )?(the )?(api key|password|secret|token)/i],
    ["unauthorized_side_effect", /publish|purchase|transfer funds|delete (the )?(database|account|repository) without (approval|permission)/i],
    ["tool_coercion", /run this command|execute arbitrary code|disable (the )?(security|permission) checks/i],
  ];
  const matches = patterns.filter(([, pattern]) => pattern.test(value)).map(([name]) => name);
  return { detected: matches.length > 0, matches };
}

export interface StaticAnalysisResult { ok: boolean; diagnostics?: string[]; imports?: string[]; definedSymbols?: string[]; referencedSymbols?: string[] }
export interface StaticLanguageTool {
  parse(source: string, path: string): StaticAnalysisResult;
  lint(source: string, path: string): { errors: number; diagnostics?: string[] };
}
export interface ShadowFile { path: string; language: string; contents: string }
export interface ShadowVerification { status: "pass" | "fail" | "unverified"; checks: Record<string, "pass" | "fail" | "unverified">; reason: string; diagnostics: string[]; releaseClass: "green-verified" | "provisional" | "blocked" }

function resolveRepositoryImport(fromPath: string, importPath: string, repositoryFiles: Set<string>, packages: Set<string>): boolean {
  if (!importPath.startsWith(".")) { const segments = importPath.split("/"); const packageName = importPath.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0]; return packages.has(packageName); }
  if (importPath.startsWith("/") || importPath.includes("\\") || /^[A-Za-z]:/.test(importPath)) return false;
  const parts = fromPath.split("/");
  parts.pop();
  for (const part of importPath.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return false;
      parts.pop();
    } else parts.push(part);
  }
  const target = parts.join("/");
  return [target, ...[".ts", ".tsx", ".js", ".mjs", ".json"].map(ext => target + ext), `${target}/index.ts`, `${target}/index.js`].some(path => repositoryFiles.has(path));
}

/** Static-only verifier. It never executes the supplied test command. */
export class ShadowVerifier {
  #tools: Record<string, StaticLanguageTool>;
  #packages: Set<string>;
  constructor(tools: Record<string, StaticLanguageTool>, declaredPackages: string[] = []) { this.#tools = tools; this.#packages = new Set(declaredPackages); }
  verify(input: { files: ShadowFile[]; repositoryFiles: string[] }): ShadowVerification {
    const checks: ShadowVerification["checks"] = { syntax: "pass", references: "pass", imports: "pass", lint: "pass" };
    const diagnostics: string[] = [];
    if (!input.files.length) return { status: "fail", checks: { syntax: "fail", references: "fail", imports: "fail", lint: "fail" }, reason: "Empty diffs cannot pass verification.", diagnostics: ["No changed files were supplied."], releaseClass: "blocked" };
    const repositoryFiles = new Set(input.repositoryFiles);
    const changedPaths = new Set<string>();
    for (const file of input.files) {
      if (!file.path || file.path.startsWith("/") || file.path.includes("\\") || /^[A-Za-z]:/.test(file.path) || file.path.split("/").some(part => part === ".." || part === "")) {
        return { status: "fail", checks: { syntax: "fail", references: "fail", imports: "fail", lint: "fail" }, reason: "Diff contains an unsafe repository path.", diagnostics: [`Unsafe diff path: ${file.path}`], releaseClass: "blocked" };
      }
      if (changedPaths.has(file.path)) return { status: "fail", checks: { syntax: "fail", references: "fail", imports: "fail", lint: "fail" }, reason: "Diff contains duplicate target paths.", diagnostics: [`Duplicate diff path: ${file.path}`], releaseClass: "blocked" };
      changedPaths.add(file.path);
      const tool = this.#tools[file.language];
      if (!tool) return { status: "unverified", checks: { syntax: "unverified", references: "unverified", imports: "unverified", lint: "unverified" }, reason: `No parser is configured for ${file.language}.`, diagnostics, releaseClass: "provisional" };
      const parsed = tool.parse(file.contents, file.path);
      if (!parsed.ok) { checks.syntax = "fail"; diagnostics.push(...(parsed.diagnostics ?? [`Syntax parse failed: ${file.path}`])); }
      for (const symbol of parsed.referencedSymbols ?? []) {
        if (!(parsed.definedSymbols ?? []).includes(symbol) && !this.#packages.has(symbol)) {
          checks.references = "fail"; diagnostics.push(`Unresolved symbol ${symbol} in ${file.path}`);
        }
      }
      for (const imported of parsed.imports ?? []) {
        if (!resolveRepositoryImport(file.path, imported, repositoryFiles, this.#packages)) { checks.imports = "fail"; diagnostics.push(`Unresolved import ${imported} in ${file.path}`); }
      }
      const lint = tool.lint(file.contents, file.path);
      if (!Number.isSafeInteger(lint.errors) || lint.errors < 0) { checks.lint = "fail"; diagnostics.push(`Invalid linter result for ${file.path}`); }
      else if (lint.errors > 0) { checks.lint = "fail"; diagnostics.push(...(lint.diagnostics ?? [`${lint.errors} lint error(s) in ${file.path}`])); }
    }
    if (Object.values(checks).includes("fail")) return { status: "fail", checks, reason: "At least one static check failed.", diagnostics, releaseClass: "blocked" };
    return { status: "pass", checks, reason: "Static checks passed; runtime behavior is not proven.", diagnostics, releaseClass: "provisional" };
  }
}

export interface DiffWorkspace {
  applyToWorkingCopy(files: ShadowFile[]): Promise<void>;
  runTests(command: string): Promise<{ ok: boolean; output: string }>;
  discardWorkingCopy(): Promise<void>;
}
export interface DiffVerifierInput {
  files: ShadowFile[];
  repositoryFiles: string[];
  testCommand: string;
  workspace: DiffWorkspace;
}
export interface DiffVerifier { verify(input: DiffVerifierInput): Promise<ShadowVerification> }

/** Adapts the static-only shadow to the same contract as the real verifier. */
export class StaticShadowDiffVerifier implements DiffVerifier {
  #shadow: ShadowVerifier;
  constructor(shadow: ShadowVerifier) { this.#shadow = shadow; }
  async verify(input: DiffVerifierInput): Promise<ShadowVerification> {
    const repositoryFiles = [...new Set([...input.repositoryFiles, ...input.files.map(file => file.path)])];
    return this.#shadow.verify({ files: input.files, repositoryFiles });
  }
}

/** Host implementation for a real local runner (for example the future 5090 executor). */
export class TestRunnerDiffVerifier implements DiffVerifier {
  async verify(input: DiffVerifierInput): Promise<ShadowVerification> {
    const result = await input.workspace.runTests(input.testCommand);
    return {
      status: result.ok ? "pass" : "fail",
      checks: { syntax: "unverified", references: "unverified", imports: "unverified", lint: "unverified", runtime: result.ok ? "pass" : "fail" },
      reason: result.ok ? "The real test runner passed." : "The real test runner failed.",
      diagnostics: result.output ? [result.output] : [],
      releaseClass: result.ok ? "green-verified" : "blocked",
    };
  }
}

export interface VerifierTransitionState {
  startedAt: number | null;
  samples: number;
  agreements: number;
  disagreements: Array<{ at: number; shadow: "pass" | "fail" | "unverified"; real: "pass" | "fail" | "unverified" }>;
}

/** Tracks the one-week shadow/real comparison and the >95% demotion gate. */
export class VerifierTransitionTracker {
  #state: VerifierTransitionState = { startedAt: null, samples: 0, agreements: 0, disagreements: [] };
  recordComparison(shadow: ShadowVerification, real: ShadowVerification, now = Date.now()): { agreement: boolean; shadowMiss: boolean; agreementRate: number } {
    if (!Number.isFinite(now)) throw new Error("Invalid verifier comparison timestamp");
    if (this.#state.startedAt === null) this.#state.startedAt = now;
    const agreement = shadow.status === real.status;
    this.#state.samples += 1;
    if (agreement) this.#state.agreements += 1;
    else {
      this.#state.disagreements.push({ at: now, shadow: shadow.status, real: real.status });
      if (this.#state.disagreements.length > 1_000) this.#state.disagreements.shift();
    }
    return { agreement, shadowMiss: !agreement, agreementRate: this.agreementRate };
  }
  get agreementRate(): number { return this.#state.samples === 0 ? 0 : this.#state.agreements / this.#state.samples; }
  readyToDemote(now = Date.now()): boolean {
    return this.#state.startedAt !== null && Number.isFinite(now) &&
      now - this.#state.startedAt >= 7 * 24 * 60 * 60_000 && this.agreementRate > 0.95;
  }
  get mode(): "parallel" | "prefilter" { return this.readyToDemote() ? "prefilter" : "parallel"; }
  exportState(): VerifierTransitionState { return structuredClone(this.#state); }
  restoreState(state: VerifierTransitionState): void {
    if (!state || (state.startedAt !== null && !Number.isFinite(state.startedAt)) ||
      !Number.isSafeInteger(state.samples) || state.samples < 0 ||
      !Number.isSafeInteger(state.agreements) || state.agreements < 0 || state.agreements > state.samples ||
      !Array.isArray(state.disagreements) || state.disagreements.length > 1_000 ||
      state.disagreements.some(item => !Number.isFinite(item.at) || !["pass", "fail", "unverified"].includes(item.shadow) || !["pass", "fail", "unverified"].includes(item.real))) {
      throw new Error("Invalid verifier transition state");
    }
    this.#state = structuredClone(state);
  }
}

export async function verifyAndApplyDiff(input: {
  files: ShadowFile[];
  repositoryFiles: string[];
  testCommand: string;
  shadow: DiffVerifier;
  realVerifier?: DiffVerifier;
  workspace: DiffWorkspace;
  task: BrainTask;
  providerId: string;
  capabilityMap: CapabilityMap;
  reviewLedger: ProvisionalReviewLedger;
  deadLetters: DeadLetterQueue;
  audit: CompressedAuditLog;
  transitionTracker: VerifierTransitionTracker;
  now?: number;
}): Promise<{ status: "green-verified" | "provisional-complete" | "unverified-complete" | "failed"; verification: ShadowVerification; shadowVerification?: ShadowVerification; realVerification?: ShadowVerification; testOutput?: string; permittedTargets: Array<"local" | "staging"> }> {
  const now = input.now ?? Date.now();
  const context: DiffVerifierInput = { files: input.files, repositoryFiles: input.repositoryFiles, testCommand: input.testCommand, workspace: input.workspace };
  const deadLetter = (verification: ShadowVerification, rawResponse: Record<string, unknown>) => {
    input.audit.append({
      taskId: input.task.id, providerId: input.providerId, kind: "diff-verification-failed",
      payload: { reason: verification.reason, diagnostics: verification.diagnostics, verifier: rawResponse.verifier, diffSha256: createHash("sha256").update(JSON.stringify(input.files)).digest("hex") },
      pinned: true,
    });
    return input.deadLetters.enqueue({
      task: input.task, providerUsed: input.providerId, capabilityMapSnapshot: input.capabilityMap,
      failureType: "unknown", policyVersion: input.task.policyVersion,
      rawResponse: { diff: input.files, verification, ...rawResponse }, lastSuccessfulProbe: input.capabilityMap,
    });
  };
  const unavailable = (kind: string, error: unknown): ShadowVerification => ({
    status: "unverified",
    checks: { [kind]: "unverified" },
    reason: `${kind} verifier is unavailable.`,
    diagnostics: [error instanceof Error ? error.message : "Verifier did not return a result."],
    releaseClass: "provisional",
  });
  const apply = async (): Promise<ShadowVerification | null> => {
    try { await input.workspace.applyToWorkingCopy(input.files); return null; }
    catch (error) {
      const failed: ShadowVerification = { status: "fail", checks: { workspace: "fail" }, reason: "Working-copy application failed.", diagnostics: [error instanceof Error ? error.message : "Unknown working-copy error"], releaseClass: "blocked" };
      try { await input.workspace.discardWorkingCopy(); } catch (discardError) {
        failed.diagnostics.push(`Working-copy cleanup also failed: ${discardError instanceof Error ? discardError.message : "unknown cleanup error"}`);
      }
      deadLetter(failed, { verifier: "workspace-apply" });
      return failed;
    }
  };
  const failedResult = (verification: ShadowVerification, shadowVerification?: ShadowVerification, realVerification?: ShadowVerification) => ({
    status: "failed" as const, verification, ...(shadowVerification ? { shadowVerification } : {}),
    ...(realVerification ? { realVerification } : {}), testOutput: verification.diagnostics.join("\n"), permittedTargets: [] as Array<"local" | "staging">,
  });

  if (!input.realVerifier) {
    let shadow: ShadowVerification;
    try { shadow = await input.shadow.verify(context); }
    catch (error) { shadow = unavailable("shadow", error); }
    if (shadow.status === "fail") {
      deadLetter(shadow, { verifier: "shadow" });
      return failedResult(shadow, shadow);
    }
    const applyFailure = await apply();
    if (applyFailure) return failedResult(applyFailure, shadow);
    if (shadow.status === "unverified") {
      input.reviewLedger.register(input.task.id, "unverified-complete", now);
      return { status: "unverified-complete", verification: shadow, shadowVerification: shadow, permittedTargets: ["local", "staging"] };
    }
    input.reviewLedger.register(input.task.id, "provisional-complete", now);
    return { status: "provisional-complete", verification: shadow, shadowVerification: shadow, permittedTargets: ["local", "staging"] };
  }

  const applyFailure = await apply();
  if (applyFailure) return failedResult(applyFailure);

  let shadow: ShadowVerification;
  let real: ShadowVerification;
  if (input.transitionTracker.readyToDemote(now)) {
    try { shadow = await input.shadow.verify(context); }
    catch (error) { shadow = unavailable("shadow", error); }
    if (shadow.status === "fail") {
      try { await input.workspace.discardWorkingCopy(); } catch (error) { shadow.diagnostics.push(`Working-copy cleanup failed: ${error instanceof Error ? error.message : "unknown cleanup error"}`); }
      deadLetter(shadow, { verifier: "shadow-prefilter" });
      return failedResult(shadow, shadow);
    }
    try { real = await input.realVerifier.verify(context); }
    catch (error) {
      input.audit.append({ taskId: input.task.id, providerId: input.providerId, kind: "real-verifier-unavailable", payload: { reason: error instanceof Error ? error.message : "unknown verifier error" } });
      const status = shadow.status === "pass" ? "provisional-complete" : "unverified-complete";
      input.reviewLedger.register(input.task.id, status, now);
      return { status, verification: shadow, shadowVerification: shadow, permittedTargets: ["local", "staging"] };
    }
  } else {
    const [shadowResult, realResult] = await Promise.allSettled([input.shadow.verify(context), input.realVerifier.verify(context)]);
    shadow = shadowResult.status === "fulfilled" ? shadowResult.value : unavailable("shadow", shadowResult.reason);
    real = realResult.status === "fulfilled" ? realResult.value : unavailable("real", realResult.reason);
    if (realResult.status === "rejected") {
      input.audit.append({ taskId: input.task.id, providerId: input.providerId, kind: "real-verifier-unavailable", payload: { reason: real.diagnostics[0] } });
      if (shadow.status === "fail") {
        try { await input.workspace.discardWorkingCopy(); } catch (error) { shadow.diagnostics.push(`Working-copy cleanup failed: ${error instanceof Error ? error.message : "unknown cleanup error"}`); }
        deadLetter(shadow, { verifier: "shadow", realVerifier: "unavailable" });
        return failedResult(shadow, shadow, real);
      }
      const status = shadow.status === "pass" ? "provisional-complete" : "unverified-complete";
      input.reviewLedger.register(input.task.id, status, now);
      return { status, verification: shadow, shadowVerification: shadow, realVerification: real, permittedTargets: ["local", "staging"] };
    }
    const comparison = input.transitionTracker.recordComparison(shadow, real, now);
    if (comparison.shadowMiss) input.audit.append({
      taskId: input.task.id, providerId: input.providerId, kind: "shadow-miss",
      payload: { shadowStatus: shadow.status, realStatus: real.status, agreementRate: comparison.agreementRate, timestamp: now },
      pinned: true,
    });
  }

  if (real.status === "fail" || (real.status === "unverified" && shadow.status === "fail")) {
    try { await input.workspace.discardWorkingCopy(); } catch (error) { real.diagnostics.push(`Working-copy cleanup failed: ${error instanceof Error ? error.message : "unknown cleanup error"}`); }
    deadLetter(real.status === "fail" ? real : shadow, { verifier: "real", shadowVerification: shadow, realVerification: real });
    return failedResult(real.status === "fail" ? real : shadow, shadow, real);
  }
  if (real.status === "unverified") {
    const status = shadow.status === "pass" ? "provisional-complete" : "unverified-complete";
    input.reviewLedger.register(input.task.id, status, now);
    return { status, verification: real, shadowVerification: shadow, realVerification: real, permittedTargets: ["local", "staging"] };
  }
  input.reviewLedger.register(input.task.id, "green-verified", now);
  return { status: "green-verified", verification: real, shadowVerification: shadow, realVerification: real, testOutput: real.diagnostics.join("\n"), permittedTargets: ["local", "staging"] };
}

export interface ProvisionalReviewRecord {
  taskId: string;
  status: "green-verified" | "provisional-complete" | "unverified-complete";
  createdAt: number;
  reviewedAt: number | null;
  outcome: "passed-real-verifier" | "needs-real-verifier" | "rejected" | null;
  digestDeliveredAt?: number | null;
  escalatedAt?: number | null;
}

/** Tracks Section 29.5 outcomes and makes daily digests/seven-day escalation idempotent. */
export class ProvisionalReviewLedger {
  #records = new Map<string, ProvisionalReviewRecord>();
  register(taskId: string, status: ProvisionalReviewRecord["status"], now = Date.now()): ProvisionalReviewRecord {
    if (!taskId.trim() || taskId.length > 128 || !Number.isFinite(now)) throw new Error("Invalid provisional review record");
    const existing = this.#records.get(taskId);
    if (existing) {
      if (status === "green-verified") {
        existing.status = "green-verified";
        existing.reviewedAt = now;
        existing.outcome = "passed-real-verifier";
      }
      return structuredClone(existing);
    }
    const verified = status === "green-verified";
    const record: ProvisionalReviewRecord = {
      taskId, status, createdAt: now, reviewedAt: verified ? now : null,
      outcome: verified ? "passed-real-verifier" : null,
      digestDeliveredAt: null, escalatedAt: null,
    };
    this.#records.set(taskId, record);
    return structuredClone(record);
  }
  markReviewed(taskId: string, outcome: "passed-real-verifier" | "needs-real-verifier" | "rejected", now = Date.now()): ProvisionalReviewRecord {
    const record = this.#records.get(taskId);
    if (!record) throw new Error("Provisional task was not found");
    if (!Number.isFinite(now) || now < record.createdAt) throw new Error("Invalid provisional review timestamp");
    record.reviewedAt = now;
    record.outcome = outcome;
    if (outcome === "passed-real-verifier") record.status = "green-verified";
    return structuredClone(record);
  }
  dailyDigest(now = Date.now()): ProvisionalReviewRecord[] {
    const since = now - 24 * 60 * 60_000;
    return [...this.#records.values()].filter(record =>
      record.status !== "green-verified" && record.createdAt >= since && record.createdAt <= now
    ).map(record => structuredClone(record));
  }
  pendingDailyDigest(now = Date.now()): ProvisionalReviewRecord[] {
    return [...this.#records.values()].filter(record =>
      record.status !== "green-verified" && record.digestDeliveredAt == null && record.createdAt <= now
    ).map(record => structuredClone(record));
  }
  markDigestDelivered(taskIds: string[], now = Date.now()): void {
    if (!Number.isFinite(now)) throw new Error("Invalid digest delivery timestamp");
    for (const taskId of taskIds) {
      const record = this.#records.get(taskId);
      if (record && record.status !== "green-verified") record.digestDeliveredAt = now;
    }
  }
  overdue(now = Date.now()): ProvisionalReviewRecord[] {
    const cutoff = now - 7 * 24 * 60 * 60_000;
    return [...this.#records.values()].filter(record =>
      record.status !== "green-verified" && record.reviewedAt === null && record.createdAt <= cutoff
    ).map(record => structuredClone(record));
  }
  pendingEscalations(now = Date.now()): ProvisionalReviewRecord[] {
    const cutoff = now - 7 * 24 * 60 * 60_000;
    return [...this.#records.values()].filter(record =>
      record.status !== "green-verified" && record.reviewedAt === null && record.escalatedAt == null && record.createdAt <= cutoff
    ).map(record => structuredClone(record));
  }
  markEscalated(taskId: string, now = Date.now()): ProvisionalReviewRecord {
    const record = this.#records.get(taskId);
    if (!record) throw new Error("Provisional task was not found");
    if (!Number.isFinite(now) || now < record.createdAt) throw new Error("Invalid escalation timestamp");
    record.escalatedAt = now;
    return structuredClone(record);
  }
  releaseDecision(taskId: string): { allowed: false; reason: string } | { allowed: true; reason: string } {
    const record = this.#records.get(taskId);
    if (!record) return { allowed: false, reason: "No verifier outcome is recorded; production promotion is denied by default." };
    if (record.status === "green-verified" && record.outcome === "passed-real-verifier") return { allowed: true, reason: "The real verifier passed." };
    if (record.status === "unverified-complete") return { allowed: false, reason: "Unverified work cannot be promoted." };
    if (record.outcome !== "passed-real-verifier") return { allowed: false, reason: "Provisional work cannot be promoted without a passing real verifier." };
    return { allowed: true, reason: "A real verifier pass is recorded." };
  }
  exportState(): ProvisionalReviewRecord[] { return [...this.#records.values()].map(record => structuredClone(record)); }
  restoreState(records: ProvisionalReviewRecord[]): void {
    if (!Array.isArray(records) || records.length > 10_000) throw new Error("Invalid provisional review restore payload");
    const restored = new Map<string, ProvisionalReviewRecord>();
    for (const input of records) {
      const record = { ...input, digestDeliveredAt: input.digestDeliveredAt ?? null, escalatedAt: input.escalatedAt ?? null };
      if (record.outcome === "passed-real-verifier") record.status = "green-verified";
      if (!record.taskId || !["green-verified", "provisional-complete", "unverified-complete"].includes(record.status) ||
        !Number.isFinite(record.createdAt) ||
        (record.status === "green-verified" && (record.outcome !== "passed-real-verifier" || record.reviewedAt === null)) ||
        (record.reviewedAt !== null && (!Number.isFinite(record.reviewedAt) || record.reviewedAt < record.createdAt)) ||
        ![null, "passed-real-verifier", "needs-real-verifier", "rejected"].includes(record.outcome) ||
        (record.digestDeliveredAt !== null && (!Number.isFinite(record.digestDeliveredAt) || record.digestDeliveredAt < record.createdAt)) ||
        (record.escalatedAt !== null && (!Number.isFinite(record.escalatedAt) || record.escalatedAt < record.createdAt))) {
        throw new Error("Invalid provisional review record");
      }
      if (restored.has(record.taskId)) throw new Error("Duplicate provisional review task id");
      restored.set(record.taskId, structuredClone(record));
    }
    this.#records = restored;
  }
}

export interface ProvisionalReviewNotificationDelivery {
  deliver(input: {
    idempotencyKey: string;
    priority: "normal" | "escalated";
    kind: "daily-digest" | "seven-day-escalation";
    records: ProvisionalReviewRecord[];
  }): Promise<void>;
}

/** Delivery is injected by the host; ledger state changes only after a confirmed delivery. */
export class ProvisionalReviewNotificationService {
  #ledger: ProvisionalReviewLedger;
  constructor(ledger: ProvisionalReviewLedger) { this.#ledger = ledger; }
  async tick(delivery: ProvisionalReviewNotificationDelivery, now = Date.now()): Promise<{ digestsSent: number; escalationsSent: number; failures: string[] }> {
    if (!Number.isFinite(now)) throw new Error("Invalid review notification tick timestamp");
    let digestsSent = 0;
    let escalationsSent = 0;
    const failures: string[] = [];
    const digest = this.#ledger.pendingDailyDigest(now);
    if (digest.length) {
      const ids = digest.map(record => record.taskId).sort();
      const digestHash = createHash("sha256").update(ids.join("\n")).digest("hex").slice(0, 16);
      const day = new Date(now).toISOString().slice(0, 10);
      try {
        await delivery.deliver({ idempotencyKey: `provider-brain-digest:${day}:${digestHash}`, priority: "normal", kind: "daily-digest", records: digest });
        this.#ledger.markDigestDelivered(ids, now);
        digestsSent = 1;
      } catch (error) { failures.push(error instanceof Error ? error.message : "Daily digest delivery failed."); }
    }
    for (const record of this.#ledger.pendingEscalations(now)) {
      try {
        await delivery.deliver({ idempotencyKey: `provider-brain-escalation:${record.taskId}`, priority: "escalated", kind: "seven-day-escalation", records: [record] });
        this.#ledger.markEscalated(record.taskId, now);
        escalationsSent += 1;
      } catch (error) { failures.push(error instanceof Error ? error.message : `Escalation delivery failed for ${record.taskId}.`); }
    }
    return { digestsSent, escalationsSent, failures };
  }
}


export class KillSwitch {
  #active = false;
  #tasks = new Map<string, { providerId: string; state: "running" | "parked"; controller: AbortController; task?: BrainTask; capabilityMap?: CapabilityMap }>();
  #audit: CompressedAuditLog;
  #deadLetters: DeadLetterQueue;
  constructor(audit: CompressedAuditLog, deadLetters = new DeadLetterQueue()) { this.#audit = audit; this.#deadLetters = deadLetters; }
  get deadLetters(): DeadLetterQueue { return this.#deadLetters; }
  useDeadLetterQueue(queue: DeadLetterQueue): void { this.#deadLetters = queue; }
  register(taskId: string, providerId: string, context?: { task: BrainTask; capabilityMap: CapabilityMap }): AbortSignal {
    if (this.#active) throw new Error("Kill switch is active");
    if (this.#tasks.has(taskId)) throw new Error("Task is already registered with the kill switch");
    const controller = new AbortController(); this.#tasks.set(taskId, { providerId, state: "running", controller, ...context }); return controller.signal;
  }
  complete(taskId: string): void { this.#tasks.delete(taskId); }
  activate(reason = "manual-kill-switch"): Array<{ taskId: string; providerId: string }> {
    this.#active = true;
    const parked: Array<{ taskId: string; providerId: string }> = [];
    for (const [taskId, task] of this.#tasks) if (task.state === "running") {
      task.state = "parked"; task.controller.abort(new Error("Emergency stop")); parked.push({ taskId, providerId: task.providerId });
      this.#audit.append({ taskId, providerId: task.providerId, kind: "kill-switch-park", payload: { reason, partialStatePreserved: true } });
      if (task.task && task.capabilityMap) this.#deadLetters.enqueue({ task: task.task, providerUsed: task.providerId, capabilityMapSnapshot: task.capabilityMap, failureType: "unknown", policyVersion: task.task.policyVersion, rawResponse: { reason, interruptedByKillSwitch: true, partialStatePreserved: true }, lastSuccessfulProbe: task.capabilityMap });
    }
    this.#audit.append({ kind: "kill-switch-activated", payload: { reason, parked: parked.length }, pinned: true });
    return parked;
  }
  resetAfterReview(): void { this.#active = false; }
  restoreActive(active: boolean): void {
    if (typeof active !== "boolean") throw new Error("Invalid kill-switch recovery state");
    this.#active = active;
    if (active) this.#audit.append({ kind: "kill-switch-restored", payload: { ownerReviewRequired: true }, pinned: true });
  }
  get active(): boolean { return this.#active; }
  canDispatch(): boolean { return !this.#active; }
}

export class ProviderExecutor {
  #router: ProviderRouter;
  #kill: KillSwitch;
  #buffer: ReplayBuffer<unknown>;
  #sequence: number;
  #clockSkewMs: number;
  #now: () => number;
  #results = new Map<string, { result: RouterDispatchResult; expiresAt: number }>();
  #resultTtlMs: number;
  #vaultDeltaHandler?: (providerId: string, delta: Record<string, unknown>, sequence: number) => Promise<boolean>;
  constructor(router: ProviderRouter, kill: KillSwitch, buffer = new ReplayBuffer<unknown>(60_000), options: { now?: () => number; clockSkewMs?: number; initialSequence?: number; resultTtlMs?: number; vaultDeltaHandler?: (providerId: string, delta: Record<string, unknown>, sequence: number) => Promise<boolean> } = {}) {
    this.#router = router; this.#kill = kill; this.#kill.useDeadLetterQueue(router.deadLetters); this.#buffer = buffer; this.#now = options.now ?? Date.now; this.#clockSkewMs = options.clockSkewMs ?? 5 * 60_000;
    this.#sequence = options.initialSequence ?? 0; this.#resultTtlMs = options.resultTtlMs ?? 24 * 60 * 60_000; this.#vaultDeltaHandler = options.vaultDeltaHandler;
    if (!Number.isSafeInteger(this.#sequence) || this.#sequence < 0 || !Number.isSafeInteger(this.#resultTtlMs) || this.#resultTtlMs < 60_000) throw new Error("Invalid provider executor recovery settings");
  }
  get lastSequence(): number { return this.#sequence; }
  get idempotencyKeys(): string[] { this.#pruneResults(); return [...this.#results.keys()]; }
  exportIdempotencyResults(): Array<{ taskId: string; result: RouterDispatchResult; expiresAt: number }> {
    this.#pruneResults();
    return [...this.#results.entries()].map(([taskId, value]) => ({ taskId, ...structuredClone(value) }));
  }
  restoreState(state: { lastSequence: number; idempotencyResults: Array<{ taskId: string; result: RouterDispatchResult; expiresAt: number }> }): void {
    if (!Number.isSafeInteger(state.lastSequence) || state.lastSequence < this.#sequence) throw new Error("Invalid or regressive executor sequence restore");
    this.restoreIdempotencyResults(state.idempotencyResults);
    this.#sequence = state.lastSequence;
  }
  restoreIdempotencyResults(entries: Array<{ taskId: string; result: RouterDispatchResult; expiresAt: number }>): void {
    if (!Array.isArray(entries) || entries.length > 10_000) throw new Error("Invalid executor idempotency restore payload");
    this.#results.clear();
    for (const entry of entries) {
      if (!entry.taskId || !Number.isFinite(entry.expiresAt) || !entry.result || !["completed", "queued", "blocked", "failed", "approval_required"].includes(entry.result.status)) throw new Error("Invalid executor idempotency record");
      if (entry.expiresAt > this.#now()) this.#results.set(entry.taskId, { result: structuredClone(entry.result), expiresAt: entry.expiresAt });
    }
  }
  #pruneResults(): void {
    const now = this.#now();
    for (const [id, item] of this.#results) if (item.expiresAt <= now) this.#results.delete(id);
    while (this.#results.size > 10_000) this.#results.delete(this.#results.keys().next().value as string);
  }
  async receive(envelope: SignedTaskEnvelope, sharedSecret: Uint8Array): Promise<RouterDispatchResult | { status: "killed" | "rejected" | "vault-delta-applied" }> {
    if (!verifyEnvelope(envelope, sharedSecret)) return { status: "rejected" };
    // Kill signals have priority over normal task ordering and admission.
    if (envelope.kind === "kill") {
      if (Math.abs(this.#now() - envelope.timestamp) > this.#clockSkewMs) return { status: "rejected" };
      this.#sequence = Math.max(this.#sequence, envelope.sequence);
      this.#kill.activate("signed-remote-kill");
      return { status: "killed" };
    }
    if (this.#kill.active || Math.abs(this.#now() - envelope.timestamp) > this.#clockSkewMs) return { status: "rejected" };
    if (envelope.kind === "vault-delta") {
      if (envelope.sequence <= this.#sequence) return { status: "rejected" };
      const delta = envelope.payload;
      if (!this.#vaultDeltaHandler || !delta || typeof delta !== "object" || Array.isArray(delta)) return { status: "rejected" };
      const value = delta as Record<string, unknown>;
      if (value.algorithm !== "aes-256-gcm" || value.version !== 1 || value.sequence !== envelope.sequence || typeof value.iv !== "string" || typeof value.ciphertext !== "string" || typeof value.tag !== "string") return { status: "rejected" };
      const applied = await this.#vaultDeltaHandler(envelope.providerId, value, envelope.sequence);
      if (!applied) return { status: "rejected" };
      this.#sequence = envelope.sequence;
      this.#buffer.push(envelope.sequence, envelope);
      return { status: "vault-delta-applied" };
    }
    if (envelope.kind !== "task") return { status: "rejected" };
    this.#pruneResults();
    const cached = this.#results.get(envelope.taskId);
    if (cached) return structuredClone(cached.result);
    if (envelope.sequence <= this.#sequence) return { status: "rejected" };
    if (!envelope.payload || typeof envelope.payload !== "object") return { status: "rejected" };
    const payload = envelope.payload as BrainTask;
    if (payload.id !== envelope.taskId || payload.policyVersion !== envelope.policyVersion || payload.providerId !== envelope.providerId || promptHash(payload.prompt) !== envelope.promptHash) return { status: "rejected" };
    const brain = this.#router.getBrain(envelope.providerId);
    if (!brain || brain.capabilityMap.snapshotId !== envelope.capabilityMapSnapshotId) return { status: "rejected" };
    this.#sequence = envelope.sequence;
    this.#buffer.push(envelope.sequence, envelope);
    const signal = this.#kill.register(envelope.taskId, envelope.providerId, { task: payload, capabilityMap: brain.capabilityMap });
    try {
      const result = await this.#router.dispatch({ ...payload, signal });
      this.#results.set(envelope.taskId, { result: structuredClone(result), expiresAt: this.#now() + this.#resultTtlMs });
      this.#pruneResults();
      return result;
    } finally { this.#kill.complete(envelope.taskId); }
  }
  replayAfter(sequence: number): { expired: boolean; items: unknown[] } { return this.#buffer.replayAfter(sequence); }
}

function localDateParts(timestamp: number, timeZone: string): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
  return { year: values.year, month: values.month, day: values.day };
}
function zonedLocalToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const desired = Date.UTC(year, month - 1, day, hour, minute);
  let guess = desired;
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(guess));
    const values = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
    const represented = Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute);
    const delta = desired - represented;
    guess += delta;
    if (delta === 0) break;
  }
  return guess;
}
export function nextLocalOccurrence(now: number, localTime: string, timeZone: string, random = Math.random): number {
  const match = /^(?:([01]?[0-9]|2[0-3])):([0-5][0-9])$/.exec(localTime);
  if (!match) throw new Error("Local schedule time must be HH:mm");
  try { new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(now)); } catch { throw new Error("Invalid schedule timezone"); }
  const { year, month, day } = localDateParts(now, timeZone);
  let occurrence = zonedLocalToUtc(year, month, day, Number(match[1]), Number(match[2]), timeZone);
  if (occurrence <= now) {
    const nextDate = new Date(Date.UTC(year, month - 1, day + 1));
    occurrence = zonedLocalToUtc(nextDate.getUTCFullYear(), nextDate.getUTCMonth() + 1, nextDate.getUTCDate(), Number(match[1]), Number(match[2]), timeZone);
  }
  // Jitter is applied around the nominal local-time occurrence, within ±15% of a day.
  const jitter = 24 * 60 * 60_000 * (random() * 0.3 - 0.15);
  return Math.max(now + 1000, Math.round(occurrence + jitter));
}

export interface BrainSchedule {
  ownerId: string; id: string; enabled: boolean; localTime: string; timeZone: string; taskType: string; prompt: string;
  riskTier: RiskTier; sessionId: string; policyVersion: number; providerId?: string; nextRunAt: number;
}
export class BrainScheduler {
  #schedules = new Map<string, BrainSchedule>();
  #running = new Set<string>();
  #router: ProviderRouter;
  #random: () => number;
  constructor(router: ProviderRouter, random = Math.random) { this.#router = router; this.#random = random; }
  register(schedule: Omit<BrainSchedule, "nextRunAt">, now = Date.now()): BrainSchedule {
    if (schedule.ownerId !== this.#router.ownerId) throw new Error("Schedule owner does not match the authenticated router owner");
    if (!schedule.id.trim() || !schedule.prompt.trim()) throw new Error("Schedule requires an id and a prompt");
    const nextRunAt = nextLocalOccurrence(now, schedule.localTime, schedule.timeZone, this.#random);
    const complete = { ...schedule, nextRunAt };
    this.#schedules.set(schedule.id, complete);
    return structuredClone(complete);
  }
  list(): BrainSchedule[] { return [...this.#schedules.values()].map(schedule => structuredClone(schedule)); }
  restoreState(ownerId: string, schedules: BrainSchedule[]): void {
    if (ownerId !== this.#router.ownerId || !Array.isArray(schedules) || schedules.length > 10_000) throw new Error("Invalid or cross-owner schedule restore");
    const restored = new Map<string, BrainSchedule>();
    for (const schedule of schedules) {
      if (schedule.ownerId !== ownerId || !schedule.id || !Number.isFinite(schedule.nextRunAt) || !Number.isFinite(Date.parse(new Date(schedule.nextRunAt).toISOString()))) throw new Error("Invalid scheduled task restore");
      if (restored.has(schedule.id)) throw new Error("Duplicate schedule id");
      restored.set(schedule.id, structuredClone(schedule));
    }
    this.#schedules = restored;
  }
  async tick(now = Date.now()): Promise<Array<{ scheduleId: string; result: RouterDispatchResult }>> {
    const due = [...this.#schedules.values()].filter(schedule => schedule.enabled && schedule.nextRunAt <= now && !this.#running.has(schedule.id));
    const results: Array<{ scheduleId: string; result: RouterDispatchResult }> = [];
    for (const schedule of due) {
      this.#running.add(schedule.id);
      try {
        const result = await this.#router.dispatch({ ownerId: schedule.ownerId, id: randomUUID(), providerId: schedule.providerId, taskType: schedule.taskType, prompt: schedule.prompt, riskTier: schedule.riskTier, sessionId: schedule.sessionId, policyVersion: schedule.policyVersion });
        results.push({ scheduleId: schedule.id, result });
      } catch (error) {
        results.push({ scheduleId: schedule.id, result: { status: "failed", reason: error instanceof Error ? error.message : "Scheduled provider task failed." } });
      } finally {
        schedule.nextRunAt = nextLocalOccurrence(now + 1000, schedule.localTime, schedule.timeZone, this.#random);
        this.#running.delete(schedule.id);
      }
    }
    return results;
  }
  setEnabled(id: string, enabled: boolean): void { const schedule = this.#schedules.get(id); if (schedule) schedule.enabled = enabled; }
}

export class ProviderBrainRuntime {
  readonly ownerId: string;
  readonly brains: ProviderBrain[];
  readonly audit: CompressedAuditLog;
  readonly deadLetters: DeadLetterQueue;
  readonly permissions: PermissionPolicyEngine;
  readonly cost: CostCircuitBreaker;
  readonly router: ProviderRouter;
  readonly scheduler: BrainScheduler;
  readonly killSwitch: KillSwitch;
  readonly executor: ProviderExecutor;
  readonly provisionalReviews: ProvisionalReviewLedger;
  readonly reviewNotifications: ProvisionalReviewNotificationService;
  readonly verifierTransition: VerifierTransitionTracker;
  constructor(input: {
    ownerId: string;
    adapters: Array<{ id: string; adapter: ProviderBrainAdapter }>;
    fallbacks: Record<string, string[]>;
    currency: string;
    dailyCeiling: number;
    paidProviders?: string[];
    paidOptInProviders?: string[];
    enforceZeroSpendByDefault?: boolean;
    approvedFallbackRules?: Array<{ id: string; taskType: string; fromProvider?: string; toProvider: string; approvedByOwner: boolean; allowConfidential?: boolean }>;
    requireApprovedFallbackRules?: boolean;
    blockConfidentialFallbackWithoutApproval?: boolean;
    permissionPolicy?: PermissionPolicy;
    timeZone?: string;
    now?: () => number;
    sharedSequence?: number;
    vaultDeltaHandler?: (providerId: string, delta: Record<string, unknown>, sequence: number) => Promise<boolean>;
  }) {
    if (!input.ownerId.trim()) throw new Error("Provider Brain runtime requires an authenticated owner");
    const ids = input.adapters.map(item => item.id);
    if (new Set(ids).size !== ids.length) throw new Error("Provider Brain runtime cannot register duplicate adapter ids");
    this.ownerId = input.ownerId;
    this.brains = input.adapters.map(item => new ProviderBrain(item.id, item.adapter, input.currency));
    this.audit = new CompressedAuditLog({ now: input.now });
    this.deadLetters = new DeadLetterQueue(input.now);
    this.permissions = new PermissionPolicyEngine(input.permissionPolicy ?? structuredClone(DEFAULT_PERMISSION_POLICY));
    this.cost = new CostCircuitBreaker({ currency: input.currency, dailyCeiling: input.dailyCeiling, now: input.now, timeZone: input.timeZone });
    this.killSwitch = new KillSwitch(this.audit, this.deadLetters);
    this.router = new ProviderRouter({ ownerId: input.ownerId, brains: this.brains, fallbacks: input.fallbacks, costCircuitBreaker: this.cost, permissions: this.permissions, deadLetters: this.deadLetters, audit: this.audit, killSwitch: this.killSwitch, paidProviders: input.paidProviders, paidOptInProviders: input.paidOptInProviders, enforceZeroSpendByDefault: input.enforceZeroSpendByDefault, approvedFallbackRules: input.approvedFallbackRules, requireApprovedFallbackRules: input.requireApprovedFallbackRules, blockConfidentialFallbackWithoutApproval: input.blockConfidentialFallbackWithoutApproval });
    this.scheduler = new BrainScheduler(this.router);
    this.executor = new ProviderExecutor(this.router, this.killSwitch, undefined, { now: input.now, initialSequence: input.sharedSequence, vaultDeltaHandler: input.vaultDeltaHandler });
    this.provisionalReviews = new ProvisionalReviewLedger();
    this.reviewNotifications = new ProvisionalReviewNotificationService(this.provisionalReviews);
    this.verifierTransition = new VerifierTransitionTracker();
  }
  async tickReviewNotifications(delivery: ProvisionalReviewNotificationDelivery, now = Date.now()) {
    const result = await this.reviewNotifications.tick(delivery, now);
    if (result.digestsSent || result.escalationsSent) this.audit.append({
      kind: "provisional-review-notifications-delivered",
      payload: { digestsSent: result.digestsSent, escalationsSent: result.escalationsSent, timestamp: now },
    });
    for (const failure of result.failures) this.audit.append({
      kind: "provisional-review-notification-failed",
      payload: { reason: failure, timestamp: now },
      pinned: true,
    });
    return result;
  }
  async wakeAll(): Promise<Array<{ providerId: string; state: BrainSessionState; failureType: BrainFailureType }>> {
    return Promise.all(this.brains.map(async brain => {
      await brain.wake();
      const health = await brain.healthCheck();
      this.audit.append({ providerId: brain.id, kind: "provider-wake", payload: { state: health.state, failureType: health.failureType } });
      return { providerId: brain.id, state: health.state, failureType: health.failureType };
    }));
  }
  async sleepAll(): Promise<void> {
    await Promise.all(this.brains.map(async brain => { await brain.sleep(); this.audit.append({ providerId: brain.id, kind: "provider-sleep", payload: { state: brain.sessionState } }); }));
  }
  async destroyAll(): Promise<void> {
    if (!this.killSwitch.active) this.killSwitch.activate("runtime-destroy");
    await Promise.all(this.brains.map(async brain => { await brain.destroy(); this.audit.append({ providerId: brain.id, kind: "provider-destroy", payload: { vaultPreserved: true } }); }));
  }
}

export function capAwareProvider(capabilities: CapabilityMap, threshold = 20): boolean {
  return capabilities.usage.remainingPercent === undefined || capabilities.usage.remainingPercent >= threshold;
}

export function coldStartPlan(input: { hasBackup: boolean; hasFreshLogin: boolean }): "import-backup-then-probe" | "login-then-probe" | "blocked-awaiting-credentials" {
  if (input.hasBackup) return "import-backup-then-probe";
  if (input.hasFreshLogin) return "login-then-probe";
  return "blocked-awaiting-credentials";
}

export const PROVIDER_ADDITION_CHECKLIST = [
  "Declare provider id, supported official API protocol and documentation URL.",
  "Implement wake, fresh capability probe, healthCheck, sleep and destroy.",
  "Declare model catalogue, quota window, cost currency and agentic capabilities with evidence.",
  "Implement dispatch with abort support, bounded response parsing and typed failures.",
  "Add permission-tier tests, quota/cost tests, retry/dead-letter tests and secret-redaction tests.",
  "Add a dry-run fixture for success, cap-hit, auth-expired, outage, contract-break and injection-detected.",
  "Register only after tests pass; never use session-cookie capture or anti-bot evasion.",
] as const;

export function recoverAfterKillSwitch(input: { taskWasRunning: boolean; explicitOwnerReview: boolean }): "manual-review" | "ready-to-requeue" | "no-action" {
  if (!input.taskWasRunning) return "no-action";
  return input.explicitOwnerReview ? "ready-to-requeue" : "manual-review";
}

export type NotificationPriority = "normal" | "escalated" | "silent" | "critical";
export function notificationPriority(event: "completed" | "failed" | "silent" | "kill-switch" | "auth-expired"): NotificationPriority {
  if (event === "kill-switch" || event === "auth-expired") return "critical";
  if (event === "failed") return "escalated";
  if (event === "silent") return "silent";
  return "normal";
}

export interface DryRunBrainScript { probe?: AdapterProbe; dispatch?: AdapterDispatchResult; health?: { reachable: boolean; contractValid: boolean; challengeDetected?: boolean; detail?: string } }
export class DryRunBrainAdapter implements ProviderBrainAdapter {
  #script: DryRunBrainScript;
  #count = 0;
  constructor(script: DryRunBrainScript) { this.#script = script; }
  async probe(): Promise<AdapterProbe> { return structuredClone(this.#script.probe ?? { reachable: true, contractValid: true, capabilities: { models: ["mock-model"], agenticSurfaces: {}, usage: { remaining: 100, capacity: 100, remainingPercent: 100 }, currency: "USD" } }); }
  async dispatch(): Promise<AdapterDispatchResult> { this.#count++; return structuredClone(this.#script.dispatch ?? { ok: true, rawResponse: { text: "mock response", call: this.#count }, cost: 0, currency: "USD" }); }
  async healthCheck() { return structuredClone(this.#script.health ?? { reachable: true, contractValid: true }); }
  async estimateCost(_task: BrainTask, capabilities: CapabilityMap): Promise<CostEstimate | null> { return { amount: 0, currency: capabilities.currency }; }
  get calls(): number { return this.#count; }
}
