/**
 * Adaptive resilience primitives for external integration calls.
 *
 * Pure, secret-free helpers that sit on top of the existing provider lifecycle
 * (provider-lifecycle.ts), rate limiters (limits.ts / rate-limit.server.ts) and
 * failure envelope (failure-envelope.ts). They do not execute retries by
 * themselves: they decide *whether* a call may be attempted now, how long to
 * wait before an explicit retry, and when a failing destination should be
 * circuit-broken so an outage is not hammered. Every external action still
 * requires its own explicit owner action or approved dispatch.
 */

import { providerRetryAt, providerRestriction } from "./provider-lifecycle.ts";

/** Jittered exponential backoff. */
export type BackoffOptions = {
  attempt: number;
  baseMs?: number;
  maxMs?: number;
  /** Fraction of the base delay that may be added or removed, clamped to 0..1/3 so attempt ranges never overlap. */
  jitterRatio?: number;
  /** Injectable RNG in [0,1); defaults to Math.random. */
  rng?: () => number;
};

export const DEFAULT_BACKOFF_BASE_MS = 500;
export const DEFAULT_BACKOFF_MAX_MS = 60_000;
export const DEFAULT_JITTER_RATIO = 0.2;

/**
 * Exponential delay for `attempt` (1-based) with bounded symmetric jitter.
 * Ranges for consecutive attempts never overlap while the base doubles, so a
 * later attempt is never scheduled sooner than an earlier one even with jitter.
 */
export function adaptiveBackoffMs(options: BackoffOptions): number {
  const requestedBase = options.baseMs ?? DEFAULT_BACKOFF_BASE_MS;
  const base = Number.isFinite(requestedBase) ? Math.max(1, requestedBase) : DEFAULT_BACKOFF_BASE_MS;
  const requestedMax = options.maxMs ?? DEFAULT_BACKOFF_MAX_MS;
  const max = Number.isFinite(requestedMax) ? Math.max(base, requestedMax) : Math.max(base, DEFAULT_BACKOFF_MAX_MS);
  const requestedRatio = options.jitterRatio ?? DEFAULT_JITTER_RATIO;
  const ratio = Number.isFinite(requestedRatio) ? Math.min(1 / 3, Math.max(0, requestedRatio)) : DEFAULT_JITTER_RATIO;
  const rng = options.rng ?? Math.random;
  const attempt = Number.isFinite(options.attempt) ? Math.max(1, Math.min(30, Math.floor(options.attempt))) : 1;
  const exponential = Math.min(max, base * 2 ** (attempt - 1));
  const rawSample = rng();
  const sample = Number.isFinite(rawSample) ? Math.min(1, Math.max(0, rawSample)) : 0.5;
  // sample in [0,1) -> multiplier in [1-ratio, 1+ratio]
  const jittered = exponential * (1 - ratio + sample * ratio * 2);
  return Math.max(0, Math.min(max, Math.round(jittered)));
}

/**
 * Parse a Retry-After header (delta seconds or HTTP-date) into a bounded
 * delay. Unusable values yield null so callers fall back to their own backoff
 * rather than treating garbage as "retry now".
 */
export function retryAfterDelayMs(
  header: string | null | undefined,
  options: { now?: number; maxMs?: number } = {},
): number | null {
  if (typeof header !== "string") return null;
  const value = header.trim();
  if (!value) return null;
  const requestedNow = options.now ?? Date.now();
  const now = Number.isFinite(requestedNow) ? requestedNow : Date.now();
  const requestedMax = options.maxMs ?? 24 * 60 * 60_000;
  const maxMs = Number.isFinite(requestedMax) ? Math.max(0, requestedMax) : 24 * 60 * 60_000;
  let delay: number;
  if (/^\d+(?:\.\d+)?$/.test(value)) delay = Number(value) * 1000;
  else if (/[A-Za-z]/.test(value)) {
    // Only HTTP-date shaped strings are parsed; "-5" or "1e5" are not dates.
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return null;
    delay = parsed - now;
  } else return null;
  if (!Number.isFinite(delay)) return null;
  return Math.max(0, Math.min(maxMs, Math.round(delay)));
}

/** Combine a server Retry-After with local adaptive backoff; the longer wins. */
export function retryDelayMs(input: {
  attempt: number;
  retryAfterHeader?: string | null;
  now?: number;
  baseMs?: number;
  maxMs?: number;
  jitterRatio?: number;
  rng?: () => number;
}): number {
  const adaptive = adaptiveBackoffMs(input);
  const server = retryAfterDelayMs(input.retryAfterHeader, { now: input.now });
  return server === null ? adaptive : Math.max(adaptive, server);
}

export type CircuitState = "closed" | "open" | "half_open";

export type CircuitSnapshot = {
  key: string;
  state: CircuitState;
  consecutiveFailures: number;
  /** ISO time the circuit opened, if open. */
  openedAt: string | null;
  /** ISO time the open circuit may next admit a trial. */
  openUntil: string | null;
  /** ISO time of the last recorded success/failure. */
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  /** Current cooldown duration in ms (grows with repeated opens). */
  cooldownMs: number;
};

export type CircuitOptions = {
  /** Number of consecutive failures before opening. */
  failureThreshold?: number;
  /** Initial cooldown when a circuit opens. */
  cooldownMs?: number;
  /** Maximum cooldown (repeated failures back off up to this). */
  maxCooldownMs?: number;
  now?: () => number;
  /** Injectable RNG for jittered cooldown; defaults to Math.random. */
  rng?: () => number;
  /** How long a half-open trial may stay unrecorded before another trial is admitted. */
  trialLeaseMs?: number;
  /** Maximum retained breaker snapshots; closed entries are evicted oldest-first first. */
  maxEntries?: number;
};

export const DEFAULT_CIRCUIT_REGISTRY_MAX_ENTRIES = 2_048;
/** Closed entries whose last activity is older than this may be evicted once the cap is hit. */
export const CIRCUIT_CLOSED_STALE_MS = 6 * 60 * 60_000;
/** Minimum spacing between under-cap stale sweeps so breaker writes stay cheap. */
const PRUNE_MIN_INTERVAL_MS = 60_000;

export const DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 3;
export const DEFAULT_CIRCUIT_COOLDOWN_MS = 30_000;
export const DEFAULT_CIRCUIT_MAX_COOLDOWN_MS = 10 * 60_000;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function freshSnapshot(key: string, cooldownMs: number): CircuitSnapshot {
  return {
    key, state: "closed", consecutiveFailures: 0, openedAt: null, openUntil: null,
    lastSuccessAt: null, lastFailureAt: null, cooldownMs,
  };
}

/**
 * Decide whether a call for `key` may be attempted at `now`. An open circuit
 * whose cooldown elapsed transitions to half_open and admits exactly one
 * trial; concurrent callers stay blocked until the trial reports a result.
 */
export function circuitDecision(
  snapshot: CircuitSnapshot | undefined,
  key: string,
  options: CircuitOptions = {},
): { allowed: boolean; state: CircuitState; retryAt: string | null; snapshot: CircuitSnapshot } {
  const now = options.now?.() ?? Date.now();
  const base = options.cooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS;
  const current = snapshot ?? freshSnapshot(key, base);
  if (current.state === "closed") return { allowed: true, state: "closed", retryAt: null, snapshot: current };
  const lease = Math.max(1, options.trialLeaseMs ?? Math.min(current.cooldownMs || base, DEFAULT_CIRCUIT_COOLDOWN_MS));
  if (current.state === "open") {
    const until = current.openUntil ? Date.parse(current.openUntil) : now;
    if (Number.isFinite(until) && now >= until) {
      const halfOpen: CircuitSnapshot = { ...current, state: "half_open", openUntil: iso(now + lease) };
      return { allowed: true, state: "half_open", retryAt: null, snapshot: halfOpen };
    }
    return { allowed: false, state: "open", retryAt: current.openUntil, snapshot: current };
  }
  // half_open: a trial is already in flight or just admitted; only one admission
  // per transition is allowed. Callers that reached this state without admitting
  // the transition are blocked until a result is recorded or the trial lease
  // expires, so a caller that dies before recording a result cannot wedge the
  // circuit half-open forever.
  if (current.openUntil) {
    const leaseEnd = Date.parse(current.openUntil);
    if (Number.isFinite(leaseEnd) && now >= leaseEnd) {
      const retrial: CircuitSnapshot = { ...current, openUntil: iso(now + lease) };
      return { allowed: true, state: "half_open", retryAt: null, snapshot: retrial };
    }
    return { allowed: false, state: "half_open", retryAt: current.openUntil, snapshot: current };
  }
  const retrial: CircuitSnapshot = { ...current, openUntil: iso(now + lease) };
  return { allowed: true, state: "half_open", retryAt: null, snapshot: retrial };
}

/**
 * Record a successful call: closes the circuit and clears failure history.
 * A success also resets the cooldown back to the initial value.
 */
export function circuitRecordSuccess(snapshot: CircuitSnapshot | undefined, key: string, options: CircuitOptions = {}): CircuitSnapshot {
  const now = options.now?.() ?? Date.now();
  const base = options.cooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS;
  const current = snapshot ?? freshSnapshot(key, base);
  return {
    ...current, key, state: "closed", consecutiveFailures: 0, openedAt: null, openUntil: null,
    lastSuccessAt: iso(now), cooldownMs: base,
  };
}

/** Classify whether an HTTP status counts as a destination failure for the circuit. */
export function circuitFailureStatus(status: number | null | undefined): boolean {
  if (typeof status !== "number" || !Number.isFinite(status)) return true; // network/transport failure
  // 0 is the "no HTTP response" sentinel used by transports that report a status
  // field: a connection that never answered is a transport failure, not a client error.
  if (status === 0) return true;
  // 408 Request Timeout is an upstream timeout, not a bad request: it counts like a transport failure.
  return status === 429 || status === 408 || status >= 500;
}

/**
 * Settle a breaker after an upstream answer: record a failure when the answer is
 * an outage (429/408/5xx or transport), otherwise record success. A non-retryable
 * refusal (400/401/403/404) still means the destination answered, so a half-open
 * trial lease is released instead of blocking other callers until it expires.
 */
export function settleCircuit(
  registry: CircuitRegistry | null | undefined,
  key: string,
  outcome: { status?: number | null; retryAfterHeader?: string | null; failure?: boolean },
): void {
  if (!registry) return;
  const hardFailure = outcome.failure ?? circuitFailureStatus(outcome.status);
  if (hardFailure) {
    registry.failure(key, {
      status: outcome.status ?? null,
      retryAfterHeader: outcome.status === 429 ? outcome.retryAfterHeader ?? null : null,
    });
  } else {
    registry.success(key);
  }
}

/**
 * Record a failure. Opens the circuit at the threshold, doubling the cooldown
 * for each subsequent failed trial up to maxCooldownMs. A caller-supplied
 * Retry-After extends the cooldown when it is longer.
 */
export function circuitRecordFailure(
  snapshot: CircuitSnapshot | undefined,
  key: string,
  options: CircuitOptions & { retryAfterHeader?: string | null; status?: number | null } = {},
): CircuitSnapshot {
  const now = options.now?.() ?? Date.now();
  const base = options.cooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS;
  const max = Math.max(base, options.maxCooldownMs ?? DEFAULT_CIRCUIT_MAX_COOLDOWN_MS);
  const threshold = Math.max(1, options.failureThreshold ?? DEFAULT_CIRCUIT_FAILURE_THRESHOLD);
  const current = snapshot ?? freshSnapshot(key, base);
  const failures = current.consecutiveFailures + 1;

  // Non-retryable client errors (e.g. 400/404) are still recorded but should not
  // alone trip the circuit: they mean the request is wrong, not the destination down.
  // When such an answer arrives during a half-open trial, the destination clearly
  // answered, so the trial is treated as healthy and the circuit closes instead of
  // staying half-open and blocking other callers until the trial lease expires.
  if (!circuitFailureStatus(options.status)) {
    if (current.state === "half_open") {
      // A non-retryable refusal inside a half-open trial means the destination
      // answered, so close the circuit and release the trial lease.
      return {
        ...current, key, state: "closed", consecutiveFailures: 0, openedAt: null, openUntil: null,
        cooldownMs: base, lastFailureAt: iso(now),
      };
    }
    if (current.state === "open") {
      // An already-open breaker keeps its outage pause: a caller that recorded a
      // non-retryable status against it never earned the right to clear it.
      return { ...current, key, lastFailureAt: iso(now) };
    }
    return { ...current, key, consecutiveFailures: 0, lastFailureAt: iso(now) };
  }

  if (failures < threshold && current.state === "closed") {
    return { ...current, key, consecutiveFailures: failures, lastFailureAt: iso(now) };
  }

  const nextCooldown = Math.min(max, current.state === "closed" ? base : Math.max(base, Math.round(current.cooldownMs * 2)));
  const serverDelay = retryAfterDelayMs(options.retryAfterHeader, { now, maxMs: max });
  const delay = Math.max(nextCooldown, serverDelay ?? 0);
  return {
    ...current, key, state: "open", consecutiveFailures: failures,
    openedAt: iso(now), openUntil: iso(now + delay), lastFailureAt: iso(now), cooldownMs: nextCooldown,
  };
}

function activityMs(snapshot: CircuitSnapshot): number {
  const stamp = snapshot.lastFailureAt ?? snapshot.lastSuccessAt ?? snapshot.openedAt ?? null;
  const parsed = stamp ? Date.parse(stamp) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Process-local registry of circuit snapshots keyed by destination. Callers
 * may pass an isolated registry for tests or per-owner isolation.
 */
export class CircuitRegistry {
  private snapshots = new Map<string, CircuitSnapshot>();
  private lastPrunedAt = 0;
  private readonly options: CircuitOptions;
  constructor(options: CircuitOptions = {}) {
    this.options = options;
  }

  /**
   * Bound retained memory: first drop closed breakers whose last activity is
   * older than `CIRCUIT_CLOSED_STALE_MS`, then evict the oldest closed breakers
   * until the map fits `maxEntries`. Open and half-open breakers are never
   * evicted, so an active outage pause cannot be forgotten by pruning.
   */
  prune(maxEntries = this.options.maxEntries ?? DEFAULT_CIRCUIT_REGISTRY_MAX_ENTRIES): void {
    const now = this.options.now?.() ?? Date.now();
    // Under the cap, the stale sweep only needs to run occasionally; the sort
    // that feeds eviction must not happen on every single breaker write.
    if (this.snapshots.size <= maxEntries && now - this.lastPrunedAt < PRUNE_MIN_INTERVAL_MS) return;
    this.lastPrunedAt = now;
    const closed = [...this.snapshots.entries()]
      .filter(([, current]) => current.state === "closed")
      .sort((a, b) => activityMs(a[1]) - activityMs(b[1]));
    for (const [key, current] of closed) {
      if (now - activityMs(current) > CIRCUIT_CLOSED_STALE_MS) this.snapshots.delete(key);
    }
    if (this.snapshots.size <= maxEntries) return;
    let excess = this.snapshots.size - maxEntries;
    for (const [key] of closed) {
      if (excess <= 0) break;
      if (!this.snapshots.has(key)) continue;
      this.snapshots.delete(key);
      excess -= 1;
    }
  }

  /** Count of retained breaker snapshots after any pruning. */
  size(): number {
    return this.snapshots.size;
  }

  /** Reserve an attempt. Returns allowed=false with the retry time when open. */
  admit(key: string): { allowed: boolean; state: CircuitState; retryAt: string | null } {
    const decision = circuitDecision(this.snapshots.get(key), key, this.options);
    this.snapshots.set(key, decision.snapshot);
    this.prune();
    return { allowed: decision.allowed, state: decision.state, retryAt: decision.retryAt };
  }

  success(key: string): CircuitSnapshot {
    const next = circuitRecordSuccess(this.snapshots.get(key), key, this.options);
    this.snapshots.set(key, next);
    this.prune();
    return next;
  }

  failure(key: string, info: { status?: number | null; retryAfterHeader?: string | null } = {}): CircuitSnapshot {
    const next = circuitRecordFailure(this.snapshots.get(key), key, { ...this.options, ...info });
    this.snapshots.set(key, next);
    this.prune();
    return next;
  }

  snapshot(key: string): CircuitSnapshot | undefined {
    const current = this.snapshots.get(key);
    return current ? { ...current } : undefined;
  }

  /** Sanitized description suitable for a health register note. */
  describe(key: string): string | null {
    const current = this.snapshots.get(key);
    if (!current) return null;
    if (current.state === "open") return `Circuit open after ${current.consecutiveFailures} failure(s). Next explicit attempt after ${current.openUntil}.`;
    if (current.state === "half_open") return `Circuit half-open: one trial may run before returning to open or closed.${current.openUntil ? ` Next trial admitted after ${current.openUntil} if none is recorded.` : ""}`;
    return current.consecutiveFailures ? `${current.consecutiveFailures} recent failure(s); circuit remains closed.` : null;
  }

  /** Keys whose breaker is currently open (or half-open) at `now`, oldest expiry last. */
  openKeys(now = Date.now()): string[] {
    const keys: string[] = [];
    for (const [key, current] of this.snapshots) {
      if (current.state === "closed") continue;
      if (current.state === "open" && current.openUntil) {
        const until = Date.parse(current.openUntil);
        if (Number.isFinite(until) && until <= now) continue;
      }
      keys.push(key);
    }
    return keys.sort();
  }

  reset(): void { this.snapshots.clear(); }
}

/** Process-wide catalogue breakers keyed outside the owner namespace. */
export const PROCESS_WIDE_CATALOG_KEYS: ReadonlySet<string> = new Set(["pipedream-components", "apis-guru", "npm-registry-search"]);

/**
 * Open (or half-open) process-wide catalogue breakers reported under
 * `catalog:<key>`, so a paused public catalogue lookup is never invisible in
 * diagnostics. Owner-scoped keys are never read here.
 */
export function collectProcessWideCatalogCircuits(
  circuits: CircuitRegistry,
  now = Date.now(),
): Record<string, { state: string; openUntil: string | null }> {
  const result: Record<string, { state: string; openUntil: string | null }> = {};
  for (const key of circuits.openKeys(now)) {
    if (!PROCESS_WIDE_CATALOG_KEYS.has(key)) continue;
    const snapshot = circuits.snapshot(key);
    if (snapshot) result["catalog:" + key] = { state: snapshot.state, openUntil: snapshot.openUntil };
  }
  return result;
}

/**
 * Process-wide integration breakers that already have a named diagnostics row
 * elsewhere; the generic ownerless sweep skips them so a single pause is not
 * reported twice under two different ids.
 */
const NAMED_PROCESS_WIDE_INTEGRATION_KEYS: ReadonlySet<string> = new Set([
  "paperclip:snapshot",
  "github:skill-source",
  "notification:email",
  "notification:push",
]);

/**
 * Every other open process-wide (non-owner) integration breaker, keyed by its
 * raw breaker key, so a paused OAuth exchange/revoke, Hyperbrowser registration,
 * Google userinfo, voice-clone listing or PC screenshot vision breaker is never
 * invisible in diagnostics. Owner-scoped keys and the named catalogue keys are
 * never read here.
 */
export function collectProcessWideIntegrationCircuits(
  circuits: CircuitRegistry,
  now = Date.now(),
): Record<string, { state: string; openUntil: string | null }> {
  const result: Record<string, { state: string; openUntil: string | null }> = {};
  for (const key of circuits.openKeys(now)) {
    if (key.startsWith("owner:")) continue;
    if (PROCESS_WIDE_CATALOG_KEYS.has(key)) continue;
    if (NAMED_PROCESS_WIDE_INTEGRATION_KEYS.has(key)) continue;
    const snapshot = circuits.snapshot(key);
    if (snapshot) result[key] = { state: snapshot.state, openUntil: snapshot.openUntil };
  }
  return result;
}

/** Map an HTTP response status to the existing provider lifecycle restriction, if any. */
export function providerRestrictionForStatus(status: number): string | null {
  return providerRestriction(status);
}

/** Extract a 3-digit HTTP status from a short error message, when present. */
export function httpStatusFromMessage(message: string): number | null {
  const match = /\bHTTP\s+(\d{3})\b/.exec(message);
  return match ? Number(match[1]) : null;
}

/**
 * Shared process-local registry used by public discovery adapters. It is
 * intentionally module state: an open circuit is a transient operational fact
 * that must outlive one request but never be persisted or treated as a
 * connection credential. Tests inject their own registry instance instead.
 */
export const sharedIntegrationCircuits = new CircuitRegistry();

/**
 * Shared process-local registry for model provider dispatches. Deliberately
 * separate from public catalogue discovery so a catalog outage never pauses
 * the owner's chosen model and vice versa. Callers pass this explicitly; a
 * test never touches it unless it opts in.
 */
export const sharedProviderCircuits = new CircuitRegistry();

/** Next explicit-retry timestamp for a provider restriction, reusing the bounded policy. */
export function providerRetryAtForStatus(status: number, retryAfter: string | null | undefined, now = Date.now()): string | null {
  if (status !== 429 && status !== 503) return null;
  return providerRetryAt(retryAfter ?? null, now);
}
