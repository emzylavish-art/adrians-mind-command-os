import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAgentResearchTools } from "./agent-research-tool.server.ts";
import { selectRelevantConnectedTools } from "./agent-connected-tools.server.ts";
import type { ResearchResult } from "./research.ts";

const result: ResearchResult = {
  ok: true,
  configured: true,
  citations: [{
    title: "Example source",
    url: "https://example.test/research",
    excerpt: "Provider returned excerpt.",
  }],
  providerAnswer: "A bounded research answer.",
  error: "",
};

describe("owner-budgeted Agent Research capability", () => {
  it("registers only when allowed and returns bounded provider sources with their evidence boundary", async () => {
    const calls: string[] = [];
    const tools = createAgentResearchTools("owner-a", {}, {
      allow: async owner => { calls.push(`limit:${owner}`); return true; },
      isPermitted: async owner => { calls.push(`permission:${owner}`); return true; },
      isHalted: async owner => { calls.push(`halt:${owner}`); return false; },
      reserve: async (owner, _db, _now, dispatch) => {
        calls.push(`reserve:${owner}:${dispatch?.provider}:${dispatch?.model}`);
        return { ok: true as const, reservationId: "hold-1" };
      },
      settle: async (owner, reservationId, settlement) => {
        calls.push(`settle:${owner}:${reservationId}:${settlement.outcome}`);
        return { ok: true as const };
      },
      search: async input => {
        const blocked = await input.beforeDispatch();
        if (blocked) return { ok: false, configured: true, citations: [], error: blocked };
        calls.push(`search:${input.query}`);
        return result;
      },
    });
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.name, "research_web");
    assert.equal(tools[0]?.capability?.module, "research");
    assert.equal(tools[0]?.capability?.permission, "read_only");
    assert.deepEqual(selectRelevantConnectedTools(tools, "Research the latest browser security changes").map(tool => tool.name), ["research_web"]);

    const executed = await tools[0]!.run({ query: "latest browser security changes" }, new AbortController().signal);
    assert.equal(executed.ok, true);
    assert.match(executed.text, /A bounded research answer/);
    assert.match(executed.text, /https:\/\/example.test\/research/);
    assert.match(executed.text, /not independently verified/);
    assert.equal(calls[0], "permission:owner-a");
    assert.equal(calls[1], "limit:owner-a");
    assert.equal(calls.filter(call => call === "permission:owner-a").length, 2);
    assert.equal(calls.filter(call => call === "halt:owner-a").length, 3);
    assert.match(calls.find(call => call.startsWith("reserve:")) ?? "", /^reserve:owner-a:xai:/);
    assert.ok(calls.includes("search:latest browser security changes"));
    assert.ok(calls.includes("settle:owner-a:hold-1:unknown"));
  });


  it("stops provider dispatch when the owner revokes Research during an Agent run", async () => {
    let permissionChecks = 0;
    let reserved = 0;
    let searched = 0;
    const tools = createAgentResearchTools("owner-a", {}, {
      allow: async () => true,
      isPermitted: async () => permissionChecks++ === 0,
      isHalted: async () => false,
      reserve: async () => { reserved++; return { ok: true as const, reservationId: "hold" }; },
      search: async input => {
        searched++;
        const blocked = await input.beforeDispatch();
        return blocked ? { ok: false, configured: true, citations: [], error: blocked } : result;
      },
    });
    const executed = await tools[0]!.run({ query: "latest news" }, new AbortController().signal);
    assert.equal(executed.ok, false);
    assert.match(executed.text, /permission was revoked/);
    assert.equal(permissionChecks, 2);
    assert.equal(reserved, 0);
    assert.equal(searched, 1);
  });

  it("withholds a completed Research result if emergency stop is enabled mid-request", async () => {
    let haltChecks = 0;
    const tools = createAgentResearchTools("owner-a", {}, {
      allow: async () => true,
      isPermitted: async () => true,
      isHalted: async () => ++haltChecks >= 3,
      reserve: async () => ({ ok: true as const, reservationId: "hold" }),
      search: async input => {
        const blocked = await input.beforeDispatch();
        return blocked ? { ok: false, configured: true, citations: [], error: blocked } : result;
      },
    });
    const executed = await tools[0]!.run({ query: "latest news" }, new AbortController().signal);
    assert.equal(executed.ok, false);
    assert.match(executed.text, /result was withheld/);
    assert.equal(haltChecks, 3);
  });

  it("does not advertise Research when the owner revoked the Research permission", () => {
    assert.deepEqual(createAgentResearchTools("owner-a", { enabled: false }, { search: async () => result }), []);
  });

  it("does not advertise Research in free-only mode", () => {
    assert.deepEqual(createAgentResearchTools("owner-a", { freeOnly: true }), []);
  });

  it("refuses a search when the account search limit is reached and never reserves or dispatches", async () => {
    let reserved = 0;
    let searched = 0;
    const tools = createAgentResearchTools("owner-a", {}, {
      allow: async () => false,
      isPermitted: async () => true,
      isHalted: async () => false,
      reserve: async () => { reserved++; return { ok: true as const, reservationId: "hold" }; },
      search: async () => { searched++; return result; },
    });
    const executed = await tools[0]!.run({ query: "latest news" }, new AbortController().signal);
    assert.equal(executed.ok, false);
    assert.match(executed.text, /search limit/);
    assert.equal(reserved, 0);
    assert.equal(searched, 0);
  });

  it("refuses a query while emergency stop is enabled", async () => {
    let reserved = 0;
    const tools = createAgentResearchTools("owner-a", {}, {
      allow: async () => true,
      isPermitted: async () => true,
      isHalted: async () => true,
      reserve: async () => { reserved++; return { ok: true as const, reservationId: "hold" }; },
      search: async () => result,
    });
    const executed = await tools[0]!.run({ query: "latest news" }, new AbortController().signal);
    assert.equal(executed.ok, false);
    assert.match(executed.text, /Emergency stop/);
    assert.equal(reserved, 0);
  });

  it("validates the single bounded query before any provider dispatch", async () => {
    let reserved = 0;
    const tools = createAgentResearchTools("owner-a", {}, {
      allow: async () => true,
      isPermitted: async () => true,
      isHalted: async () => false,
      reserve: async () => { reserved++; return { ok: true as const, reservationId: "hold" }; },
      search: async () => result,
    });
    const executed = await tools[0]!.run({ query: "x", ownerId: "other" }, new AbortController().signal);
    assert.equal(executed.ok, false);
    assert.match(executed.text, /one query/);
    assert.equal(reserved, 0);
  });
});
