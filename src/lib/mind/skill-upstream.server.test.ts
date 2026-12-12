import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectPublicGitHubSkillSource } from "./skill-upstream.server.ts";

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
