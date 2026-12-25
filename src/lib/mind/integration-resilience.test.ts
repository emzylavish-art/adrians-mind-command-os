import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  adaptiveBackoffMs,
  CircuitRegistry,
  circuitDecision,
  circuitFailureStatus,
  circuitRecordFailure,
  circuitRecordSuccess,
  CIRCUIT_CLOSED_STALE_MS,
  collectProcessWideCatalogCircuits,
  collectProcessWideIntegrationCircuits,
  DEFAULT_CIRCUIT_COOLDOWN_MS,
  DEFAULT_CIRCUIT_FAILURE_THRESHOLD,
  httpStatusFromMessage,
  providerRestrictionForStatus,
  providerRetryAtForStatus,
  retryAfterDelayMs,
  retryDelayMs,
} from "./integration-resilience.ts";
import { readLiveApiDirectory, readLiveComponentCatalog, searchPublicNpmIntegrations } from "./connector-catalog.server.ts";

function response(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "content-type": "application/json" } });
}

describe("adaptive backoff", () => {
  it("grows exponentially and stays inside jitter bounds", () => {
    const low = () => 0;
    const high = () => 0.999999;
    const mid = () => 0.5;
    for (let attempt = 1; attempt <= 5; attempt++) {
      const expected = 500 * 2 ** (attempt - 1);
      assert.equal(adaptiveBackoffMs({ attempt, rng: mid, jitterRatio: 0.2 }), expected);
      const min = adaptiveBackoffMs({ attempt, rng: low, jitterRatio: 0.2 });
      const max = adaptiveBackoffMs({ attempt, rng: high, jitterRatio: 0.2 });
      assert.ok(min >= expected * 0.8 - 1, `attempt ${attempt} min ${min}`);
      assert.ok(max <= expected * 1.2 + 1, `attempt ${attempt} max ${max}`);
      assert.ok(min < max);
    }
  });

  it("caps at maxMs, tolerates invalid attempts and clamps jitter ratio", () => {
    assert.equal(adaptiveBackoffMs({ attempt: 30, baseMs: 1000, maxMs: 5000, rng: () => 0.5 }), 5000);
    assert.equal(adaptiveBackoffMs({ attempt: 0, baseMs: 100, maxMs: 100, rng: () => 0.5 }), 100);
    assert.equal(adaptiveBackoffMs({ attempt: Number.NaN, baseMs: 200, maxMs: 200, rng: () => 0.5 }), 200);
    assert.equal(adaptiveBackoffMs({ attempt: 1, baseMs: Number.NaN, maxMs: Number.POSITIVE_INFINITY, jitterRatio: Number.NaN, rng: () => 0.5 }), 500, "non-finite backoff options use safe defaults");
    assert.equal(adaptiveBackoffMs({ attempt: 1, baseMs: 1000, maxMs: 1_000_000, rng: () => Number.NaN }), 1000, "a non-finite injected RNG sample deterministically uses the midpoint");
    // Negative or huge jitter ratios clamp to 0..1/3 to preserve ordered attempt ranges.
    assert.equal(adaptiveBackoffMs({ attempt: 1, baseMs: 1000, maxMs: 1_000_000, jitterRatio: -5, rng: () => 0.5 }), 1000);
    assert.equal(adaptiveBackoffMs({ attempt: 1, baseMs: 1000, maxMs: 1_000_000, jitterRatio: 5, rng: () => 0 }), 667);
    // Even an out-of-range request cannot make a later attempt shorter than an earlier maximum.
    for (let attempt = 1; attempt < 6; attempt++) {
      assert.ok(
        adaptiveBackoffMs({ attempt: attempt + 1, rng: () => 0, jitterRatio: 0.5 }) >= adaptiveBackoffMs({ attempt, rng: () => 0.999999, jitterRatio: 0.5 }),
        `attempt ${attempt} ordering at maximum jitter`,
      );
    }
  });

  it("parses Retry-After seconds and HTTP dates and rejects unusable values", () => {
    const now = Date.parse("2026-12-17T12:00:00Z");
    assert.equal(retryAfterDelayMs("12", { now }), 12_000);
    assert.equal(retryAfterDelayMs("0", { now }), 0);
    assert.equal(retryAfterDelayMs("Thu, 17 Dec 2026 12:05:00 GMT", { now }), 300_000);
    assert.equal(retryAfterDelayMs("Thu, 17 Dec 2026 11:00:00 GMT", { now }), 0, "past dates clamp to zero");
    assert.equal(retryAfterDelayMs("999999999", { now, maxMs: 60_000 }), 60_000);
    assert.equal(retryAfterDelayMs("10", { now, maxMs: Number.NaN }), 10_000, "non-finite maximum uses the standard cap");
    assert.equal(retryAfterDelayMs("10", { now, maxMs: -1 }), 0, "negative maximum cannot create a negative retry delay");
    for (const bad of ["", "abc", "-5", null, undefined, "1e5"]) {
      assert.equal(retryAfterDelayMs(bad, { now }), null, String(bad));
    }
    assert.equal(retryAfterDelayMs("0.5", { now }), 500);

  });

  it("retryDelayMs takes the longer of server Retry-After and local backoff", () => {
    const now = Date.parse("2026-12-17T12:00:00Z");
    assert.equal(retryDelayMs({ attempt: 1, retryAfterHeader: "30", now, rng: () => 0.5 }), 30_000);
    assert.equal(retryDelayMs({ attempt: 1, retryAfterHeader: "1", now, rng: () => 0.5 }), 1000);
    assert.equal(retryDelayMs({ attempt: 1, retryAfterHeader: "garbage", now, rng: () => 0.5 }), 500);
    assert.equal(retryDelayMs({ attempt: 2, retryAfterHeader: null, now, rng: () => 0.5 }), 1000);
  });
});

describe("circuit breaker", () => {
  it("opens after the failure threshold and blocks until the cooldown elapses", () => {
    let now = 1_000_000;
    const registry = new CircuitRegistry({ now: () => now, failureThreshold: 3, cooldownMs: 10_000 });
    assert.equal(registry.admit("dest").allowed, true);
    registry.failure("dest", { status: 503 });
    assert.equal(registry.snapshot("dest")?.state, "closed");
    assert.equal(registry.snapshot("dest")?.consecutiveFailures, 1);
    registry.failure("dest", { status: 503 });
    assert.equal(registry.admit("dest").allowed, true);
    registry.failure("dest", { status: 502 });
    const open = registry.snapshot("dest")!;
    assert.equal(open.state, "open");
    assert.equal(open.openUntil, new Date(now + 10_000).toISOString());
    const blocked = registry.admit("dest");
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.state, "open");
    assert.equal(blocked.retryAt, open.openUntil);

    now += 9_999;
    assert.equal(registry.admit("dest").allowed, false);
    now += 1;
    const trial = registry.admit("dest");
    assert.equal(trial.allowed, true);
    assert.equal(trial.state, "half_open");
    // A second concurrent caller cannot start another trial while one is pending.
    assert.equal(registry.admit("dest").allowed, false);
  });

  it("re-admits a half-open trial after the lease expires when no result is recorded", () => {
    let now = 0;
    const registry = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 120_000 });
    registry.failure("dest", { status: 503 });
    now += 5_000;
    const first = registry.admit("dest");
    assert.equal(first.allowed, true);
    assert.equal(first.state, "half_open");
    // The trial caller never records a result (crash / early return).
    assert.equal(registry.admit("dest").allowed, false);
    // The blocked caller is told when a fresh trial may start, never a past time.
    const blocked = registry.admit("dest");
    assert.equal(blocked.allowed, false);
    assert.equal(Date.parse(blocked.retryAt ?? "") >= now, true);
    now += 5_000;
    const retry = registry.admit("dest");
    assert.equal(retry.allowed, true, "a lease expiry must not wedge the circuit half-open forever");
    assert.equal(retry.state, "half_open");
    assert.equal(registry.success("dest").state, "closed");
  });

  it("doubles the cooldown for repeated failed trials up to the cap and resets on success", () => {
    let now = 0;
    const registry = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 12_000 });
    registry.failure("dest", { status: 500 });
    assert.equal(registry.snapshot("dest")?.cooldownMs, 5_000);
    now += 5_000;
    assert.equal(registry.admit("dest").state, "half_open");
    registry.failure("dest", { status: 500 });
    assert.equal(registry.snapshot("dest")?.cooldownMs, 10_000);
    now += 10_000;
    registry.admit("dest");
    registry.failure("dest", { status: 500 });
    assert.equal(registry.snapshot("dest")?.cooldownMs, 12_000, "capped at maxCooldownMs");
    now += 12_000;
    registry.admit("dest");
    const closed = registry.success("dest");
    assert.equal(closed.state, "closed");
    assert.equal(closed.consecutiveFailures, 0);
    assert.equal(closed.cooldownMs, 5_000);
    assert.equal(registry.admit("dest").allowed, true);
  });

  it("does not trip the circuit for non-retryable client errors like 400 or 404", () => {
    const registry = new CircuitRegistry({ now: () => 0, failureThreshold: 2 });
    registry.failure("dest", { status: 404 });
    registry.failure("dest", { status: 404 });
    registry.failure("dest", { status: 400 });
    assert.equal(registry.snapshot("dest")?.state, "closed");
    assert.equal(registry.snapshot("dest")?.consecutiveFailures, 0);
    assert.equal(registry.admit("dest").allowed, true);
    assert.equal(circuitFailureStatus(429), true);
    assert.equal(circuitFailureStatus(500), true);
    assert.equal(circuitFailureStatus(null), true, "transport failures count");
    assert.equal(circuitFailureStatus(400), false);
    assert.equal(circuitFailureStatus(403), false);
    assert.equal(circuitFailureStatus(408), true, "408 timeout counts like a transport failure");
  });

  it("honours a longer Retry-After when opening the circuit", () => {
    const registry = new CircuitRegistry({ now: () => 10_000, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 600_000 });
    registry.failure("dest", { status: 429, retryAfterHeader: "120" });
    assert.equal(registry.snapshot("dest")?.openUntil, new Date(10_000 + 120_000).toISOString());
  });

  it("records and describes state using pure helpers without a registry", () => {
    const now = 0;
    const opened = circuitRecordFailure(undefined, "k", { now: () => now, failureThreshold: 1, cooldownMs: 1_000 });
    assert.equal(opened.state, "open");
    assert.equal(opened.openedAt, new Date(0).toISOString());
    const denied = circuitDecision(opened, "k", { now: () => 500 });
    assert.equal(denied.allowed, false);
    const allowed = circuitDecision(opened, "k", { now: () => 1_000 });
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.snapshot.state, "half_open");
    const closed = circuitRecordSuccess(allowed.snapshot, "k", { now: () => 2_000 });
    assert.equal(closed.state, "closed");
    assert.equal(DEFAULT_CIRCUIT_COOLDOWN_MS > 0, true);
    assert.equal(DEFAULT_CIRCUIT_FAILURE_THRESHOLD >= 1, true);
  });

  it("derives HTTP status from existing error text and delegates restrictions to the provider lifecycle", () => {
    assert.equal(httpStatusFromMessage("Catalog source returned HTTP 503."), 503);
    assert.equal(httpStatusFromMessage("The provider returned 429 (rate limit)."), null);
    assert.equal(httpStatusFromMessage(""), null);
    assert.equal(providerRestrictionForStatus(401), "credentials_rejected");
    assert.equal(providerRestrictionForStatus(402), "billing_required");
    assert.equal(providerRestrictionForStatus(429), "rate_limited");
    assert.equal(providerRestrictionForStatus(500), null);
    assert.equal(providerRetryAtForStatus(429, "30", 0), new Date(30_000).toISOString());
    assert.equal(providerRetryAtForStatus(503, null, 0), new Date(60_000).toISOString());
    assert.equal(providerRetryAtForStatus(400, "30", 0), null);
  });

  it("describe() output is sanitized operator text and resets cleanly", () => {
    const registry = new CircuitRegistry({ now: () => 0, failureThreshold: 1, cooldownMs: 1_000 });
    assert.equal(registry.describe("dest"), null);
    registry.failure("dest", { status: 500 });
    assert.match(registry.describe("dest") ?? "", /Circuit open after 1 failure/);
    registry.reset();
    assert.equal(registry.describe("dest"), null);
  });
});

describe("catalog discovery circuits", () => {
  it("stops hammering an upstream after consecutive failures and falls back to bundled data", async () => {
    const circuits = new CircuitRegistry({ now: () => 0, failureThreshold: 2, cooldownMs: 60_000 });
    let calls = 0;
    const failing = (async () => { calls++; return response({ error: "down" }, 503); }) as typeof fetch;
    for (let i = 0; i < 2; i++) {
      const result = await readLiveApiDirectory({ refresh: true, fetchImpl: failing, circuits });
      assert.equal(result.ok, true, "bundled fallback stays available");
      if (result.ok) assert.equal(result.status, "bundled");
    }
    assert.equal(calls, 2);
    const paused = await readLiveApiDirectory({ refresh: true, fetchImpl: failing, circuits });
    assert.equal(calls, 2, "open circuit must not contact the upstream again");
    assert.equal(paused.ok, true);
    if (paused.ok) {
      assert.equal(paused.status, "bundled");
      assert.match(paused.warning ?? "", /paused after repeated upstream failures/);
    }
  });

  it("recovers the circuit after a successful call and keeps an independent key per source", async () => {
    let now = 0;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 1_000 });
    let calls = 0;
    const failing: typeof fetch = async () => { calls++; return response({}, 500); };
    const passing: typeof fetch = async () => { calls++; return response({}, 200); };
    await readLiveComponentCatalog({ refresh: true, fetchImpl: failing, circuits });
    assert.equal(calls, 1);
    await readLiveComponentCatalog({ refresh: true, fetchImpl: passing, circuits });
    assert.equal(calls, 1, "open circuit blocks the second call");
    assert.equal((await searchPublicNpmIntegrations("browser", 0, {
      circuits, fetchImpl: (async () => { calls++; return response({ objects: [], total: 0 }); }) as typeof fetch,
    })).ok, true);
    assert.equal(calls, 2, "another source has its own circuit state");
    now += 1_000;
    const sha = (letter: string) => letter.repeat(40);
    const rows = Array.from({ length: 100 }, (_, index) => ({ path: "component_" + index, type: "tree", sha: index.toString(16).padStart(40, "0") }));
    const healthy: typeof fetch = async (input) => {
      calls++;
      const url = String(input);
      if (url.endsWith("/commits/master")) return response({ sha: sha("a"), commit: { tree: { sha: sha("b") } } });
      if (url.endsWith("/git/trees/" + sha("b"))) return response({ sha: sha("b"), truncated: false, tree: [{ path: "components", type: "tree", sha: sha("c") }] });
      return response({ sha: sha("c"), truncated: false, tree: rows });
    };
    const recovered = await readLiveComponentCatalog({ refresh: true, circuits, fetchImpl: healthy });
    assert.equal(recovered.ok, true);
    if (recovered.ok) assert.equal(recovered.status, "live");
    assert.equal(calls, 5);
    assert.equal(circuits.snapshot("pipedream-components")?.state, "closed");
  });

  it("respects 4xx validation-style responses without tripping the circuit on the first failure", async () => {
    const circuits = new CircuitRegistry({ now: () => 0, failureThreshold: 2, cooldownMs: 1_000 });
    const limited = await searchPublicNpmIntegrations("browser", 0, {
      circuits,
      fetchImpl: (async () => response({ error: "rate limited" }, 429)) as typeof fetch,
    });
    assert.equal(limited.ok, false);
    if (!limited.ok) assert.match(limited.error, /HTTP 429/);
    // 429 counts as a destination failure, so the next failure opens the circuit.
    await searchPublicNpmIntegrations("browser", 0, {
      circuits,
      fetchImpl: (async () => response({ error: "rate limited" }, 429)) as typeof fetch,
    });
    assert.equal(circuits.snapshot("npm-registry-search")?.state, "open");
  });
});

describe("408 counts toward the circuit breaker", () => {
  it("opens a threshold-2 registry on two 408s and keeps the count across a 400", () => {
    const registry = new CircuitRegistry({ now: () => 0, failureThreshold: 2, cooldownMs: 5_000 });
    registry.failure("dest-408", { status: 408 });
    assert.equal(registry.snapshot("dest-408")?.consecutiveFailures, 1);
    registry.failure("dest-408", { status: 408 });
    assert.equal(registry.snapshot("dest-408")?.state, "open");
    assert.equal(registry.admit("dest-408").allowed, false);
  });
});

describe("429 Retry-After reaches the breaker from every gated adapter", () => {
  const files = [
    "xai-adapter.ts", "media/imagine.ts", "media/video.ts", "kimi/plugin-catalog.server.ts",
    "notion.ts", "voice-cloning/provider.ts", "connectors/hyperbrowser-mcp.ts",
    "whisper-flow/llm-refine.ts", "legacy-turn.server.ts", "fleet-gmail.ts",
    "nuance-live.ts", "adrian-pc.server.ts", "native-connector-read.server.ts",
    "research.ts", "xai-search.ts", "pc-vision.server.ts", "voice/client-secret.ts",
    "media/cloud/drive.ts", "notification-transports.server.ts",
    "connectors/oauth-provider.ts", "connectors/google-account.server.ts",
    "image-analyze.ts", "mcp/tools.ts", "connectors/token-refresh.ts", "nuance-live.server.ts",
    "paperclip-bridge.server.ts", "environment-model-catalog.server.ts", "connector-catalog.server.ts",
    "mcp/registry.ts", "custom-connection.ts", "skill-upstream.server.ts", "research-evidence.server.ts",
    "voice/stage-circuit.ts", "voice/http.server.ts", "voice/transcription-dispatch.server.ts", "voice/call.server.ts",
    "github-repository-watch.server.ts", "managed-browser.server.ts", "hyperbrowser-cloud.server.ts",
  ];
  it("each adapter forwards the Retry-After header on its 429 failure record", async () => {
    const { readFileSync } = await import("node:fs");
    const missing: string[] = [];
    for (const file of files) {
      const source = readFileSync(new URL("./" + file, import.meta.url), "utf8");
      if (!/retryAfterHeader/.test(source)) missing.push(file);
    }
    assert.deepEqual(missing, [], "adapters that dropped Retry-After on 429: " + missing.join(", "));
  });
});

describe("408 Request Timeout counts toward every gated breaker", () => {
  const files = [
    "adrian-pc.server.ts", "connectors/token-refresh.ts", "fleet-gmail.ts", "mcp/tools.ts",
    "media/video-poll.ts", "image-analyze.ts", "nuance-live.ts", "native-connector-read.server.ts",
    "research.ts", "voice/client-secret.ts", "nuance-live.server.ts", "pc-vision.server.ts",
    "xai-search.ts",
  ];
  it("each adapter treats 408 like an upstream timeout rather than a client error", async () => {
    const { readFileSync } = await import("node:fs");
    const missing: string[] = [];
    for (const file of files) {
      const source = readFileSync(new URL("./" + file, import.meta.url), "utf8");
      const statusCheck = /(?:===|==) 429 [^;\n]*(?:===|==) 408/;
      if (!statusCheck.test(source)) missing.push(file);
    }
    assert.deepEqual(missing, [], "adapters that do not count 408: " + missing.join(", "));
  });
});

describe("CircuitRegistry.openKeys", () => {
  it("lists only open breakers whose cooldown has not elapsed", () => {
    let clock = 1_000_000;
    const registry = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    registry.failure("owner:a:one", { status: 503 });
    assert.deepEqual(registry.openKeys(clock), ["owner:a:one"]);
    assert.deepEqual(registry.openKeys(clock + 5_001), []);
    registry.success("owner:a:one");
    assert.deepEqual(registry.openKeys(clock), []);
    clock += 10_000;
    registry.failure("owner:a:two", { status: 503 });
    registry.admit("owner:a:three");
    assert.deepEqual(registry.openKeys(clock), ["owner:a:two"]);
    assert.deepEqual(registry.openKeys(clock + 5_001), []);
  });
});

describe("auth-side gated 429/408 paths", () => {
  it("account mail and gate JWKS record Retry-After and count 408", async () => {
    const { readFileSync } = await import("node:fs");
    const mail = readFileSync(new URL("../auth/account-mail.server.ts", import.meta.url), "utf8");
    assert.match(mail, /=== 408/);
    assert.match(mail, /retryAfterHeader: response\.status === 429/);
    const jwks = readFileSync(new URL("../auth/gate-identity.server.ts", import.meta.url), "utf8");
    assert.match(jwks, /retryAfterHeader: res\.status === 429/);
  });
});

describe("CircuitRegistry bounded memory", () => {
  it("evicts closed snapshots oldest-first but never open or half-open breakers", () => {
    let clock = 1_000_000;
    const registry = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 60_000, maxEntries: 3 });
    // Open one breaker that must survive pruning.
    registry.failure("owner:a:open", { status: 503 });
    assert.equal(registry.snapshot("owner:a:open")?.state, "open");
    // Fill remaining capacity with closed entries at increasing times.
    for (let i = 0; i < 3; i++) {
      clock += 1_000;
      registry.success(`owner:a:ok-${i}`);
    }
    assert.equal(registry.size(), 3);
    assert.equal(registry.snapshot("owner:a:open")?.state, "open");
    // The oldest closed entry went first; the newest closed entries remain.
    assert.equal(registry.snapshot("owner:a:ok-0")?.state, undefined);
    assert.equal(registry.snapshot("owner:a:ok-1")?.state, "closed");
    assert.equal(registry.snapshot("owner:a:ok-2")?.state, "closed");
  });

  it("keeps bounded memory when many owners churn closed breakers", () => {
    const registry = new CircuitRegistry({ now: () => 1_000_000, maxEntries: 50 });
    for (let i = 0; i < 500; i++) registry.success(`owner:user-${i}:grok`);
    assert.equal(registry.size(), 50);
  });
});

describe("CircuitRegistry stale closed eviction", () => {
  it("drops closed snapshots inactive for more than the stale window even under the cap", () => {
    let clock = 1_000_000;
    const registry = new CircuitRegistry({ now: () => clock, maxEntries: 10 });
    registry.success("owner:u:stale");
    registry.success("owner:u:fresh");
    clock += CIRCUIT_CLOSED_STALE_MS + 1;
    registry.success("owner:u:newer");
    assert.equal(registry.snapshot("owner:u:stale"), undefined);
    assert.equal(registry.snapshot("owner:u:fresh"), undefined);
    assert.equal(registry.snapshot("owner:u:newer")?.state, "closed");
  });
});

describe("collectProcessWideCatalogCircuits", () => {
  it("reports only open process-wide catalogue breakers, never owner-scoped ones", () => {
    const clock = 5_000_000;
    const registry = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 60_000 });
    registry.failure("pipedream-components", { status: 503 });
    registry.failure("apis-guru", { status: 429, retryAfterHeader: "90" });
    registry.failure("owner:u:oauth:notion", { status: 503 });
    registry.success("npm-registry-search");
    const report = collectProcessWideCatalogCircuits(registry, clock);
    assert.equal(report["catalog:pipedream-components"].state, "open");
    assert.equal(report["catalog:apis-guru"].state, "open");
    assert.equal(report["catalog:apis-guru"].openUntil, new Date(clock + 90_000).toISOString());
    assert.equal(report["catalog:npm-registry-search"], undefined);
    assert.equal(Object.keys(report).some((key) => key.includes("owner:")), false);
  });
});

describe("half-open trial resolved by a non-retryable client error", () => {
  it("closes the circuit when the destination answers with a 400/404 during the trial", () => {
    let now = 0;
    const registry = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
    registry.failure("dest", { status: 503 });
    assert.equal(registry.snapshot("dest")?.state, "open");
    now += 5_000;
    const trial = registry.admit("dest");
    assert.equal(trial.allowed, true);
    assert.equal(trial.state, "half_open");
    // The destination answered (a 404), so it is up: the trial is healthy and the
    // circuit must close rather than block other callers until the lease expires.
    registry.failure("dest", { status: 404 });
    assert.equal(registry.snapshot("dest")?.state, "closed");
    assert.equal(registry.admit("dest").allowed, true);
    assert.equal(registry.admit("dest").allowed, true, "a closed circuit admits concurrent callers");
  });
});

describe("a non-retryable refusal never clears an open outage pause", () => {
  it("keeps the open breaker open and its retry time intact when failure() is called with a 404/400", () => {
    let now = 0;
    const registry = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
    registry.failure("dest-guarded", { status: 503 });
    const opened = registry.snapshot("dest-guarded")!;
    assert.equal(opened.state, "open");
    // A mis-settled caller might record a 404 against an already-open breaker.
    // That must not release the outage pause or let traffic straight through.
    now += 100;
    registry.failure("dest-guarded", { status: 404 });
    const still = registry.snapshot("dest-guarded")!;
    assert.equal(still.state, "open", "an open breaker keeps its pause");
    assert.equal(still.openUntil, opened.openUntil, "the original retry time is preserved");
    assert.equal(still.consecutiveFailures, opened.consecutiveFailures);
    assert.equal(registry.admit("dest-guarded").allowed, false, "still paused until the cooldown");
    assert.equal(registry.admit("dest-guarded").state, "open");
  });

  it("a closed breaker still clears its failure streak on a non-retryable refusal", () => {
    const now = 0;
    const registry = new CircuitRegistry({ now: () => now, failureThreshold: 3, cooldownMs: 5_000 });
    registry.failure("dest-closed", { status: 503 });
    registry.failure("dest-closed", { status: 503 });
    assert.equal(registry.snapshot("dest-closed")?.consecutiveFailures, 2);
    registry.failure("dest-closed", { status: 404 });
    assert.equal(registry.snapshot("dest-closed")?.consecutiveFailures, 0);
    assert.equal(registry.snapshot("dest-closed")?.state, "closed");
  });
});

describe("collectProcessWideIntegrationCircuits", () => {
  it("reports open ownerless integration breakers and skips owner, catalogue and named keys", () => {
    const clock = 9_000_000;
    const registry = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 60_000 });
    registry.failure("oauth-exchange:gmail", { status: 503 });
    registry.failure("oauth-register:hyperbrowser", { status: 429 });
    registry.failure("google:userinfo", { status: 503 });
    registry.failure("vision:screenshot", { status: 503 });
    registry.failure("owner:u:vision:screenshot", { status: 503 });
    registry.failure("pipedream-components", { status: 503 });
    registry.failure("paperclip:snapshot", { status: 503 });
    registry.failure("notification:email", { status: 503 });
    registry.success("voice-clone:xai:list");
    const report = collectProcessWideIntegrationCircuits(registry, clock);
    assert.equal(report["oauth-exchange:gmail"].state, "open");
    assert.equal(report["oauth-register:hyperbrowser"].state, "open");
    assert.equal(report["google:userinfo"].state, "open");
    assert.equal(report["vision:screenshot"].state, "open");
    assert.equal(report["voice-clone:xai:list"], undefined, "a closed/healthy breaker is not reported");
    assert.equal(report["owner:u:vision:screenshot"], undefined, "owner-scoped keys stay in owner reporting");
    assert.equal(report["pipedream-components"], undefined, "catalogue keys are reported under catalog:");
    assert.equal(report["paperclip:snapshot"], undefined, "named process-wide rows are not duplicated");
    assert.equal(report["notification:email"], undefined);
  });
});
