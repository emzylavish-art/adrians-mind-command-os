import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectGithubRepository } from "./github-repository-watch.server.ts";

function fakeResponse(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "content-type": "application/json" } });
}
function fixtures() {
  const repo = {
    full_name: "acme/owned-project", html_url: "https://github.com/acme/owned-project",
    description: "A public project", default_branch: "main", stargazers_count: 10,
    forks_count: 2, open_issues_count: 3, archived: false,
    pushed_at: "2026-12-01T12:00:00Z", topics: ["research", "tools"],
  };
  const commits = [{
    sha: "a".repeat(40), html_url: "https://github.com/acme/owned-project/commit/" + "a".repeat(40),
    commit: { message: "Improve research evidence\n\nDetails", author: { date: "2026-12-01T12:00:00Z" } },
  }];
  const pulls = [{
    number: 12, title: "Read-only research watcher", html_url: "https://github.com/acme/owned-project/pull/12",
    updated_at: "2026-12-02T12:00:00Z", user: { login: "reviewer" }, draft: true,
  }];
  const issues = [
    { number: 7, title: "Add tests", html_url: "https://github.com/acme/owned-project/issues/7", updated_at: "2026-12-03T12:00:00Z", user: { login: "contributor" } },
    { number: 12, title: "Pull request item is excluded", html_url: "https://github.com/acme/owned-project/issues/12", pull_request: { url: "https://api.github.com/repos/acme/owned-project/pulls/12" } },
  ];
  const calls: string[] = [];
  const saved: Array<{ owner: string; input: Record<string, unknown> }> = [];
  const fetchImpl = async (url: string) => {
    calls.push(url);
    if (url.endsWith("/commits?per_page=8")) return fakeResponse(commits);
    if (url.endsWith("/pulls?state=open&per_page=8")) return fakeResponse(pulls);
    if (url.endsWith("/issues?state=open&per_page=8")) return fakeResponse(issues);
    if (url === "https://api.github.com/repos/acme/owned-project") return fakeResponse(repo);
    throw new Error("Unexpected URL");
  };
  const save = async (owner: string, input: Record<string, unknown>) => {
    saved.push({ owner, input });
    return { reportId: "saved-report", revision: saved.length };
  };
  const list = async () => ({ items: [], nextCursor: null });
  return { fetchImpl, calls, saved, save, list };
}

test("GitHub repository research is read-only, source-backed, and saved to the verified owner's Research Library", async () => {
  const f = fixtures();
  const result = await inspectGithubRepository({ repository: "acme/owned-project", accountOwnerId: "mind-account-1" }, {
    fetchImpl: f.fetchImpl,
    save: f.save as never,
    list: f.list as never,
    now: () => new Date("2026-12-10T12:00:00.000Z"),
  });
  assert.equal(result.ok, true);
  assert.equal(result.owner, "acme");
  assert.equal(result.repo, "owned-project");
  assert.equal(f.calls.length, 4);
  assert.ok(f.calls.every(url => url.startsWith("https://api.github.com/repos/acme/owned-project")));
  assert.equal(f.saved.length, 1);
  assert.equal(f.saved[0].owner, "mind-account-1");
  assert.equal(f.saved[0].input.question, "GitHub repository watch: acme/owned-project");
  assert.deepEqual(f.saved[0].input.tags, ["github-watch", "source-audit", "awaiting-execute"]);
  assert.equal((f.saved[0].input.result as { route: { provider: string } }).route.provider, "github-public-api");
  assert.equal(result.report?.persistence?.saved, true);
  assert.equal(result.report?.evidence?.length, 4); // repository metadata, one commit, one pull, and one issue
  assert.match(result.report?.summary ?? "", /No code was edited, merged, deployed, or executed/);
});

test("GitHub repository metadata response caps and cancels oversized streams", async () => {
  const f = fixtures();
  let reads = 0;
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(reads === 1 ? 500_000 : 1));
      if (reads === 2) controller.enqueue(new Uint8Array(25_000));
    },
    cancel() { canceled = true; },
  });
  const fetchImpl = async (url: string) => url === "https://api.github.com/repos/acme/owned-project"
    ? new Response(stream, { status: 200 })
    : f.fetchImpl(url);
  const result = await inspectGithubRepository({ repository: "acme/owned-project", accountOwnerId: "mind-account-1" }, {
    fetchImpl: fetchImpl as never, save: f.save as never, list: f.list as never,
  });
  assert.equal(result.ok, false);
  assert.equal(f.saved.length, 0);
  assert.equal(reads, 2);
  assert.equal(canceled, true);
});

test("invalid and non-public repository identifiers fail before any network request", async () => {
  const f = fixtures();
  const result = await inspectGithubRepository({ repository: "https://github.com/acme/owned-project", accountOwnerId: "mind-account-1" }, {
    fetchImpl: f.fetchImpl, save: f.save as never, list: f.list as never,
  });
  assert.equal(result.ok, false);
  assert.equal(f.calls.length, 0);
  assert.equal(f.saved.length, 0);
});

test("GitHub public API authentication, 404 and rate-limit errors do not create empty research reports", async () => {
  for (const status of [401, 403, 404, 429]) {
    const f = fixtures();
    const result = await inspectGithubRepository({ repository: "acme/owned-project", accountOwnerId: "mind-account-1" }, {
      fetchImpl: async () => fakeResponse({ message: "not available" }, status),
      save: f.save as never, list: f.list as never,
    });
    assert.equal(result.ok, false);
    assert.equal(f.saved.length, 0);
    assert.match(result.error ?? "", status === 404 ? /private or does not exist/ : status === 403 || status === 429 ? /rate limit or access policy/ : /HTTP 401/);
  }
});

test("local OpenClaw synthesis is saved separately from inspected GitHub facts and only same-repository source URLs are retained", async () => {
  const f = fixtures();
  const result = await inspectGithubRepository({
    repository: "acme/owned-project",
    accountOwnerId: "mind-account-1",
    analysis: "The local agent found a potential orchestration gap. This is a model-generated hypothesis.",
    analysisModel: "local/qwen-fixture",
    analysisRequestId: "gateway-request-1",
    analysisSources: [
      "https://github.com/acme/owned-project/blob/main/AGENTS.md",
      "https://github.com/acme/owned-project/blob/main/src/agent.ts",
      "https://example.com/not-github",
      "https://github.com/other/repo/blob/main/secret.md",
      "javascript:alert(1)",
    ],
  }, {
    fetchImpl: f.fetchImpl, save: f.save as never, list: f.list as never,
    now: () => new Date("2026-12-10T12:00:00.000Z"),
  });
  assert.equal(result.ok, true);
  assert.equal(result.report?.route?.provider, "openclaw-local");
  assert.equal(result.report?.providerAnswer, "The local agent found a potential orchestration gap. This is a model-generated hypothesis.");
  assert.equal(result.report?.route?.reportedModel, "local/qwen-fixture");
  assert.equal(result.report?.route?.requestId, "gateway-request-1");
  const localReferences = result.report?.evidence?.filter(source => source.providerId === "openclaw-local-reference") ?? [];
  assert.equal(localReferences.length, 2);
  assert.ok(localReferences.every(source => source.status === "discovered" && source.fetchedAt === null && source.contentHash === null));
  assert.equal(result.report?.report?.findings.some(finding => finding.status === "provider-synthesis"), true);
  assert.equal(result.report?.report?.uncertainties.some(line => /provider synthesis/i.test(line)), true);
  assert.deepEqual(f.saved[0].input.tags, ["github-watch", "source-audit", "awaiting-execute", "openclaw-analysis"]);
  assert.equal(f.saved[0].owner, "mind-account-1");
});

test("GitHub rate-limit errors carry the exact reset time when GitHub supplies one", async () => {
  const f = fixtures();
  const now = () => new Date("2026-12-17T10:00:00Z");
  const resetAt = new Date("2026-12-17T10:30:00Z");
  const limited = await inspectGithubRepository({ repository: "acme/owned-project", accountOwnerId: "mind-account-1" }, {
    now,
    fetchImpl: async () => Response.json({ message: "API rate limit exceeded" }, {
      status: 403,
      headers: { "x-ratelimit-reset": String(Math.floor(resetAt.getTime() / 1000)), "x-ratelimit-remaining": "0" },
    }),
    save: f.save as never, list: f.list as never,
  });
  assert.equal(limited.ok, false);
  assert.equal(limited.retryAt, resetAt.toISOString());
  assert.match(limited.error ?? "", /Retry after 2026-12-17T10:30:00\.000Z/);

  // Retry-After seconds are converted to an absolute time too.
  const retryAfter = await inspectGithubRepository({ repository: "acme/owned-project", accountOwnerId: "mind-account-1" }, {
    now,
    fetchImpl: async () => Response.json({ message: "rate limited" }, { status: 429, headers: { "retry-after": "120" } }),
    save: f.save as never, list: f.list as never,
  });
  assert.equal(retryAfter.ok, false);
  assert.equal(retryAfter.retryAt, "2026-12-17T10:02:00.000Z");
  assert.match(retryAfter.error ?? "", /Retry after 2026-12-17T10:02:00\.000Z/);

  // Without a reset hint the message stays honest and no retryAt is invented.
  const bare = await inspectGithubRepository({ repository: "acme/owned-project", accountOwnerId: "mind-account-1" }, {
    now,
    fetchImpl: async () => fakeResponse({ message: "forbidden" }, 403),
    save: f.save as never, list: f.list as never,
  });
  assert.equal(bare.ok, false);
  assert.equal(bare.retryAt, undefined);
  assert.match(bare.error ?? "", /reset window/);
});

test("a repeatedly failing GitHub watch pauses per owner and recovers after the cooldown", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 1_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
  const key = "owner:owner-g:github:watch";
  let calls = 0;
  let fail = true;
  const fetchImpl = async (url: string) => {
    calls += 1;
    if (fail) return fakeResponse({ message: "rate limited" }, 429);
    if (url.endsWith("/commits?per_page=8")) return fakeResponse([{ sha: "a".repeat(40), html_url: "https://github.com/acme/repo/commit/" + "a".repeat(40), commit: { message: "m", author: { date: "2026-12-01T12:00:00Z" } } }]);
    if (url.endsWith("/pulls?state=open&per_page=8")) return fakeResponse([]);
    if (url.endsWith("/issues?state=open&per_page=8")) return fakeResponse([]);
    return fakeResponse({ full_name: "acme/repo", html_url: "https://github.com/acme/repo", description: "", default_branch: "main" });
  };
  const deps = { fetchImpl, now: () => new Date(clock), save: async () => ({ reportId: "r", revision: 1 }), list: async () => ({ items: [], nextCursor: null }), circuits, circuitKey: key };
  for (let attempt = 0; attempt < 2; attempt++) {
    const failed = await inspectGithubRepository({ repository: "acme/repo", accountOwnerId: "owner-g" }, deps);
    assert.equal(failed.ok, false);
  }
  assert.equal(circuits.snapshot(key)?.state, "open");
  const before = calls;
  const paused = await inspectGithubRepository({ repository: "acme/repo", accountOwnerId: "owner-g" }, deps);
  assert.equal(paused.ok, false);
  assert.match(paused.error ?? "", /paused after repeated upstream failures/);
  assert.equal(calls, before, "an open circuit makes no request");
  clock += 6_000;
  fail = false;
  const recovered = await inspectGithubRepository({ repository: "acme/repo", accountOwnerId: "owner-g" }, deps);
  assert.equal(recovered.ok, true, recovered.error ?? "recovery should succeed");
  assert.equal(circuits.snapshot(key)?.state, "closed");
});

test("a rate-limit reset time extends the breaker cooldown beyond the default", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const clock = Date.parse("2026-12-17T12:00:00.000Z");
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 600_000 });
  const key = "owner:owner-rl:github:watch";
  const deps = {
    fetchImpl: async () => Response.json({ message: "rate limited" }, { status: 429, headers: { "retry-after": "120" } }),
    now: () => new Date(clock), circuits, circuitKey: key,
  };
  const result = await inspectGithubRepository({ repository: "acme/repo", accountOwnerId: "owner-rl" }, deps);
  assert.equal(result.ok, false);
  const snapshot = circuits.snapshot(key)!;
  assert.equal(snapshot.state, "open");
  assert.equal(Date.parse(snapshot.openUntil ?? "") > clock + 5_000, true, "reset window extends the cooldown");
});

test("a 503 with Retry-After records the real status and header on the watch breaker", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const now = () => Date.parse("2026-12-10T12:00:00.000Z");
  const circuits = new CircuitRegistry({ now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 600_000 });
  const result = await inspectGithubRepository({ repository: "acme/owned-project", accountOwnerId: "owner-1" }, {
    fetchImpl: (async () => new Response("{}", { status: 503, headers: { "retry-after": "120" } })) as unknown as typeof fetch,
    save: async () => ({ reportId: "x", revision: 1 }) as never,
    list: async () => ({ items: [], nextCursor: null }) as never,
    now: () => new Date(now()),
    circuits,
    circuitKey: "owner:owner-1:github:watch",
  });
  assert.equal(result.ok, false);
  const snap = circuits.snapshot("owner:owner-1:github:watch");
  assert.equal(snap?.state, "open");
  assert.equal(snap?.openUntil, new Date(now() + 120_000).toISOString(), "Retry-After: 120 extends the breaker pause");
});

test("a 404 repository is recorded as a 404 and does not trip the breaker", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const now = () => Date.parse("2026-12-10T12:00:00.000Z");
  const circuits = new CircuitRegistry({ now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 600_000 });
  const result = await inspectGithubRepository({ repository: "acme/missing", accountOwnerId: "owner-1" }, {
    fetchImpl: (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch,
    save: async () => ({ reportId: "x", revision: 1 }) as never,
    list: async () => ({ items: [], nextCursor: null }) as never,
    now: () => new Date(now()),
    circuits,
    circuitKey: "owner:owner-1:github:watch",
  });
  assert.equal(result.ok, false);
  assert.equal(circuits.snapshot("owner:owner-1:github:watch")?.state, "closed", "a 404 is a client error, not an outage");
});


test("a 404 answer during a half-open trial closes the watch breaker", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = Date.parse("2026-12-10T12:00:00.000Z");
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 600_000 });
  const key = "owner:owner-trial:github:watch";
  const deps = (status: number) => ({
    fetchImpl: (async () => new Response("{}", { status })) as unknown as typeof fetch,
    save: async () => ({ reportId: "x", revision: 1 }) as never,
    list: async () => ({ items: [], nextCursor: null }) as never,
    now: () => new Date(clock),
    circuits,
    circuitKey: key,
  });
  await inspectGithubRepository({ repository: "acme/trial", accountOwnerId: "owner-trial" }, deps(503));
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  const result = await inspectGithubRepository({ repository: "acme/trial", accountOwnerId: "owner-trial" }, deps(404));
  assert.equal(result.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 404 is a live GitHub API answer, not an outage");
});

test("a malformed 2xx GitHub payload resolves a half-open watch trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 7_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-shape:github:watch";
  const base = { fetchImpl: async () => Response.json({ message: "boom" }, { status: 503 }), now: () => new Date(clock), save: async () => ({ reportId: "r", revision: 1 }), list: async () => ({ items: [], nextCursor: null }), circuits, circuitKey: key };
  await inspectGithubRepository({ repository: "acme/repo", accountOwnerId: "owner-shape" }, base);
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  const malformed = await inspectGithubRepository({ repository: "acme/repo", accountOwnerId: "owner-shape" }, {
    ...base,
    fetchImpl: async () => new Response("not json", { status: 200, headers: { "content-type": "application/json" } }),
  });
  assert.equal(malformed.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "malformed 2xx JSON from GitHub is an answer, not an outage");
});

test("a caller abort releases a half-open GitHub watch trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 2_500_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-abort:github:watch";
  const down = async () => fakeResponse({ message: "boom" }, 503);
  await inspectGithubRepository({ repository: "acme/repo", accountOwnerId: "owner-abort" }, {
    fetchImpl: down, now: () => new Date(clock), save: async () => ({ reportId: "r", revision: 1 }), list: async () => ({ items: [], nextCursor: null }), circuits, circuitKey: key,
  });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  const controller = new AbortController();
  const stop = async () => { controller.abort(); throw new Error("caller stopped the watch"); };
  await inspectGithubRepository({ repository: "acme/repo", accountOwnerId: "owner-abort", signal: controller.signal }, {
    fetchImpl: stop as never, now: () => new Date(clock), save: async () => ({ reportId: "r", revision: 1 }), list: async () => ({ items: [], nextCursor: null }), circuits, circuitKey: key,
  });
  assert.equal(circuits.snapshot(key)?.state, "closed", "a caller abort is not an upstream outage");
});

test("a local Research Library listing failure after the GitHub reads does not re-open the watch breaker", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 1_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-local-list:github:watch";
  const f = fixtures();
  let fail = true;
  const fetchImpl = async (url: string) => {
    if (fail) return fakeResponse({ message: "boom" }, 503);
    return f.fetchImpl(url);
  };
  const base = { fetchImpl, now: () => new Date(clock), save: f.save as never, list: f.list as never, circuits, circuitKey: key };
  const opened = await inspectGithubRepository({ repository: "acme/owned-project", accountOwnerId: "owner-local-list" }, base);
  assert.equal(opened.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  fail = false;
  const listed = await inspectGithubRepository({ repository: "acme/owned-project", accountOwnerId: "owner-local-list" }, {
    ...base,
    list: async () => { throw new Error("Research Library listing unavailable"); },
  });
  assert.equal(listed.ok, false);
  assert.match(listed.error ?? "", /Research Library listing unavailable/i);
  assert.equal(circuits.snapshot(key)?.state, "closed", "the GitHub API answered; a local listing failure is not an outage");
});
