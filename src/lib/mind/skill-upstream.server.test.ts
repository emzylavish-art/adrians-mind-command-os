import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectPublicGitHubSkillSource, refreshSkillSourceWatches, skillSourceDue } from "./skill-upstream.server.ts";
import type { SkillSourceWatch } from "./types.ts";

const commit = "a".repeat(40);
const markdown = [
  "---",
  "name: safe-research-skill",
  "description: Research public documentation and summarize findings.",
  "---",
  "",
  "# Safe research",
  "",
  "Use approved read-only sources and cite the result.",
].join("\n");

function fixture(options: { license?: string; source?: string; status?: number } = {}) {
  const calls: string[] = [];
  const request = async (url: URL) => {
    calls.push(url.pathname + url.search);
    if (options.status) return { ok: false, status: options.status, text: async () => JSON.stringify({ message: "limited" }) };
    if (url.pathname === "/repos/example/skills") {
      return { ok: true, status: 200, text: async () => JSON.stringify({
        full_name: "example/skills", archived: false, disabled: false, private: false,
        license: options.license === "" ? null : { spdx_id: options.license ?? "MIT" },
      }) };
    }
    if (url.pathname === "/repos/example/skills/commits") {
      return { ok: true, status: 200, text: async () => JSON.stringify([{ sha: commit }]) };
    }
    if (url.pathname === "/repos/example/skills/contents/agent/SKILL.md") {
      const raw = options.source ?? markdown;
      return { ok: true, status: 200, text: async () => JSON.stringify({
        type: "file", path: "agent/SKILL.md", encoding: "base64",
        content: Buffer.from(raw, "utf8").toString("base64"), sha: "b".repeat(40),
      }) };
    }
    return { ok: false, status: 404, text: async () => "{}" };
  };
  return { calls, request };
}

test("GitHub skill source is pinned to exact commit, size-limited, licensed and inert", async () => {
  const f = fixture();
  const result = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request: f.request });
  assert.equal(result.ok, true);
  if (!result.ok || result.unchanged) return;
  assert.equal(result.repository, "example/skills");
  assert.equal(result.commitSha, commit);
  assert.equal(result.license, "MIT");
  assert.equal(result.title, "safe-research-skill");
  assert.equal(result.markdown, markdown);
  assert.equal(result.blobSha, "b".repeat(40));
  assert.match(result.contentHash, /^[a-f0-9]{64}$/);
  assert.equal(f.calls.length, 3);
  assert.ok(f.calls[2].includes("?ref=" + commit));
  assert.ok(result.sourceUrl.includes("/blob/" + commit + "/"));
});

test("cancels an oversized GitHub skill metadata stream before materializing it", async () => {
  let reads = 0;
  let canceled = false;
  const request = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        reads++;
        controller.enqueue(new Uint8Array(reads === 1 ? 1_000_000 : 1));
        if (reads === 2) controller.enqueue(new Uint8Array(16_000));
      },
      cancel() { canceled = true; },
    }),
    text: async () => "{}",
  });
  const result = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request });
  assert.equal(result.ok, false);
  assert.equal(reads, 2);
  assert.equal(canceled, true);
});

test("unchanged pinned commit is acknowledged without downloading content", async () => {
  const f = fixture();
  const result = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md", knownCommit: commit }, { request: f.request });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.unchanged, true);
  assert.equal(f.calls.length, 2);
});

test("rejects repository traversal, path traversal, unlicensed sources and secrets", async () => {
  const f = fixture();
  const repo = await inspectPublicGitHubSkillSource({ repository: "example/../private", path: "agent/SKILL.md" }, { request: f.request });
  assert.equal(repo.ok, false);
  assert.equal(f.calls.length, 0);
  const path = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "../SKILL.md" }, { request: f.request });
  assert.equal(path.ok, false);
  assert.equal(f.calls.length, 0);
  const unlicensed = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request: fixture({ license: "" }).request });
  assert.equal(unlicensed.ok, false);
  const secret = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request: fixture({ source: markdown + "\napi_key=sk-live-example" }).request });
  assert.equal(secret.ok, false);
});

test("GitHub rate limits and malformed skill frontmatter fail closed", async () => {
  const limited = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request: fixture({ status: 429 }).request });
  assert.equal(limited.ok, false);
  if (!limited.ok) assert.match(limited.error, /rate limit/i);
  const invalid = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request: fixture({ source: "# no frontmatter" }).request });
  assert.equal(invalid.ok, false);
});

function watch(overrides: Partial<SkillSourceWatch> = {}): SkillSourceWatch {
  return {
    id: "example/skills:agent/SKILL.md", repository: "example/skills", path: "agent/SKILL.md",
    importedCommit: "", autoCheck: true, draftId: null, latestCommit: null, latestLicense: null,
    latestSourceUrl: null, latestContentHash: null, pendingMarkdown: null, latestTitle: null, latestSummary: null,
    lastCheckedAt: null, status: "unchecked", lastError: "", ...overrides,
  };
}

test("background skill source check stores one bounded pending markdown for owner review", async () => {
  const f = fixture();
  const result = await refreshSkillSourceWatches([watch()], "2026-12-12T10:00:00.000Z", 1, { request: f.request });
  assert.equal(result.checked, 1);
  assert.equal(result.watches[0]?.status, "update_available");
  assert.equal(result.watches[0]?.latestCommit, commit);
  assert.equal(result.watches[0]?.latestLicense, "MIT");
  assert.equal(result.watches[0]?.latestTitle, "safe-research-skill");
  assert.equal("markdown" in (result.watches[0] ?? {}), false);
  assert.equal(result.watches[0]?.pendingMarkdown, markdown);
  assert.ok(Buffer.byteLength(result.watches[0]?.pendingMarkdown ?? "", "utf8") <= 20_000);
  assert.equal(f.calls.length, 3);
});

test("background check preserves an unimported update when the upstream commit is unchanged", async () => {
  const f = fixture();
  const pending = watch({
    importedCommit: "b".repeat(40), latestCommit: commit, status: "update_available",
    lastCheckedAt: "2026-12-12T00:00:00.000Z",
  });
  const result = await refreshSkillSourceWatches([pending], "2026-12-12T10:00:00.000Z", 1, { request: f.request });
  assert.equal(result.watches[0]?.status, "update_available");
  assert.equal(result.watches[0]?.latestCommit, commit);
  assert.equal(result.watches[0]?.importedCommit, "b".repeat(40));
  assert.equal(f.calls.length, 2);
});

test("automatic checks respect per-source opt-out and six-hour interval", async () => {
  const f = fixture();
  const optedOut = watch({ autoCheck: false });
  const recent = watch({ lastCheckedAt: "2026-12-12T09:00:00.000Z" });
  assert.equal(skillSourceDue(optedOut, "2026-12-12T10:00:00.000Z"), false);
  assert.equal(skillSourceDue(recent, "2026-12-12T10:00:00.000Z"), false);
  const result = await refreshSkillSourceWatches([optedOut, recent], "2026-12-12T10:00:00.000Z", 10, { request: f.request });
  assert.equal(result.checked, 0);
  assert.equal(f.calls.length, 0);
});

test("source check errors are recorded without changing the imported version", async () => {
  const f = fixture({ status: 429 });
  const original = watch({ importedCommit: "b".repeat(40) });
  const result = await refreshSkillSourceWatches([original], "2026-12-12T10:00:00.000Z", 1, { request: f.request });
  assert.equal(result.watches[0]?.status, "error");
  assert.equal(result.watches[0]?.importedCommit, "b".repeat(40));
  assert.match(result.watches[0]?.lastError ?? "", /rate limit/i);
});

test("skill source reads are circuit-gated: an open breaker refuses without contacting GitHub", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const { SKILL_SOURCE_CIRCUIT_KEY } = await import("./skill-upstream.server.ts");
  let clock = 1_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
  const f = fixture({ status: 429 });
  // Two upstream failures open the breaker (the injected request still runs for these).
  for (let i = 0; i < 2; i += 1) {
    const failed = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request: f.request, circuits });
    assert.equal(failed.ok, false);
  }
  assert.equal(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.state, "open");
  const callsBefore = f.calls.length;
  const paused = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request: f.request, circuits });
  assert.equal(paused.ok, false);
  if (!paused.ok) assert.match(paused.error, /paused after repeated upstream failures/);
  assert.equal(f.calls.length, callsBefore, "no GitHub read is made while the breaker is open");
  // After the cooldown a healthy check closes the breaker.
  clock += 6_000;
  const healthy = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request: fixture().request, circuits });
  assert.equal(healthy.ok, true);
  assert.equal(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.state, "closed");
});

test("a 404 and a licence-less repository resolve a half-open skill-source trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const { SKILL_SOURCE_CIRCUIT_KEY } = await import("./skill-upstream.server.ts");
  let clock = 3_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request: fixture({ status: 503 }).request, circuits });
  assert.equal(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.state, "open");
  clock += 5_000;
  const missing = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request: fixture({ status: 404 }).request, circuits });
  assert.equal(missing.ok, false);
  assert.equal(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.state, "closed", "a 404 is a live GitHub answer, not an outage");
  await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request: fixture({ status: 503 }).request, circuits });
  clock += 5_000;
  const unlicensed = await inspectPublicGitHubSkillSource({ repository: "example/skills", path: "agent/SKILL.md" }, { request: fixture({ license: "" }).request, circuits });
  assert.equal(unlicensed.ok, false);
  assert.equal(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.state, "closed", "a rejected licence is not a GitHub outage");
});

test("malformed 2xx skill metadata and a broken 2xx body resolve a half-open trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const { SKILL_SOURCE_CIRCUIT_KEY } = await import("./skill-upstream.server.ts");
  let clock = 4_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const repo = { repository: "example/skills", path: "agent/SKILL.md" };
  await inspectPublicGitHubSkillSource(repo, { request: fixture({ status: 503 }).request, circuits });
  assert.equal(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.state, "open");
  clock = Date.parse(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.openUntil ?? "") + 1;
  // A 2xx whose JSON is wrong is GitHub answering badly, not an outage.
  const invalid = await inspectPublicGitHubSkillSource(repo, {
    request: async () => ({ ok: true, status: 200, text: async () => "not json" }),
    circuits,
  });
  assert.equal(invalid.ok, false);
  assert.equal(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.state, "closed", "invalid 2xx metadata is not an outage");
  // A 2xx whose body breaks mid-read is the same class of shape defect.
  await inspectPublicGitHubSkillSource(repo, { request: fixture({ status: 503 }).request, circuits });
  assert.equal(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.state, "open");
  clock = Date.parse(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.openUntil ?? "") + 1;
  const broken = await inspectPublicGitHubSkillSource(repo, {
    request: async () => ({ ok: true, status: 200, text: async () => { throw new TypeError("body stream broke"); } }),
    circuits,
  });
  assert.equal(broken.ok, false);
  assert.equal(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.state, "closed", "a 2xx whose body broke is not an outage");
});

test("a transport throw or timeout on a skill-source read opens the breaker instead of resolving as success", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const { SKILL_SOURCE_CIRCUIT_KEY } = await import("./skill-upstream.server.ts");
  let clock = 5_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const repo = { repository: "example/skills", path: "agent/SKILL.md" };
  // No HTTP status line arrived: a socket error is a GitHub outage and must trip the breaker,
  // not be released as a trial success by the finally block.
  const socket = await inspectPublicGitHubSkillSource(repo, {
    circuits,
    request: async () => { throw new Error("socket hang up"); },
  });
  assert.equal(socket.ok, false);
  assert.equal(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.state, "open", "a transport throw is an outage");
  // After the cooldown, another transport failure (connection refused) must
  // re-open the breaker instead of being released as a half-open trial success.
  clock += 6_000;
  const refused = await inspectPublicGitHubSkillSource(repo, {
    circuits,
    request: async () => { throw Object.assign(new Error("connect ECONNREFUSED 140.82.121.6:443"), { code: "ECONNREFUSED" }); },
  });
  assert.equal(refused.ok, false);
  assert.equal(circuits.snapshot(SKILL_SOURCE_CIRCUIT_KEY)?.state, "open", "repeated transport throws keep the breaker open");
});
