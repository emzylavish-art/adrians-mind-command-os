import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAgentGithubReadTools } from "./agent-github-read.server.ts";
import type { resolveOAuthAccessToken } from "./connectors/token-refresh.ts";

const validToken = (async () => ({ ok: true, token: "fixture", grant: { connectedAt: "fixture-grant" }, refreshed: false })) as unknown as typeof resolveOAuthAccessToken;
const signal = () => new AbortController().signal;

describe("GitHub repository read", () => {
  it("uses the owner's grant and returns bounded repository metadata", async () => {
    let called = false;
    const tools = await createAgentGithubReadTools("owner", { token: validToken, halt: async () => false, request: async (url, init) => {
      called = true;
      assert.equal(url, "https://api.github.com/repos/example/project");
      assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer fixture");
      assert.equal(init?.redirect, "error");
      return Response.json({ full_name: "example/project", default_branch: "main", secret: "must not be returned" });
    } });
    const result = await tools[0]!.run({ owner: "example", repo: "project" }, signal());
    assert.equal(result.ok, true);
    assert.match(result.text, /example\/project/);
    assert.doesNotMatch(result.text, /must not be returned/);
    assert.equal(called, true);
  });

  it("blocks invalid targets and a halt before dispatch", async () => {
    let halted = false;
    const tools = await createAgentGithubReadTools("owner", { token: validToken, halt: async () => halted, request: async () => { throw new Error("must not dispatch"); } });
    assert.equal((await tools[0]!.run({ owner: "../other", repo: "x" }, signal())).ok, false);
    halted = true;
    assert.equal((await tools[0]!.run({ owner: "example", repo: "project" }, signal())).ok, false);
  });

  it("does not advertise a tool when the owner has no grant", async () => {
    const missing = (async () => ({ ok: false, error: "not connected" })) as unknown as typeof resolveOAuthAccessToken;
    assert.deepEqual(await createAgentGithubReadTools("owner", { token: missing, halt: async () => false }), []);
  });

  it("stops if the connected account changes before the call", async () => {
    let count = 0;
    const token = (async () => ({ ok: true, token: "fixture", grant: { connectedAt: String(++count) }, refreshed: false })) as unknown as typeof resolveOAuthAccessToken;
    const tools = await createAgentGithubReadTools("owner", { token, halt: async () => false, request: async () => { throw new Error("must not dispatch"); } });
    assert.equal((await tools[0]!.run({ owner: "example", repo: "project" }, signal())).ok, false);
  });
});
