import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { agentProviderForConnection, createBudgetedAgentModel, usesSavedWorkspaceContext, type AgentDispatchDependencies } from "./agent-model-dispatch.server.ts";
import { runBoundedAgent } from "./agent.ts";
import { emptyWorkspace } from "./workspace.ts";
import { DEFAULT_FINANCIAL_POLICY, type FinancialPolicy } from "./financial-policy.ts";
import { approveFinancialRequest, readFinancialSnapshot, saveFinancialPolicy } from "./financial-policy.server.ts";
import { readDispatchPolicy, reserveOwnerDispatch, settleOwnerDispatch } from "./dispatch-controls.server.ts";

test("Files search is treated as saved workspace context at every model-dispatch guard", () => {
  assert.equal(usesSavedWorkspaceContext([{ role: "tool", toolCallId: "files-1", name: "search_files", content: "synthetic file result" }]), true);
  assert.equal(usesSavedWorkspaceContext([{ role: "tool", toolCallId: "notes-1", name: "search_notes", content: "synthetic note result" }]), true);
  assert.equal(usesSavedWorkspaceContext([{ role: "tool", toolCallId: "mcp-1", name: "mcp_docs_search", content: "synthetic remote result" }]), false);
});

test("saved BYOK host mappings preserve canonical provider identity in Agent receipts", () => {
  assert.equal(agentProviderForConnection("groq"), "groq");
  assert.equal(agentProviderForConnection("openrouter"), "openrouter");
  assert.equal(agentProviderForConnection("openai"), "openai");
  assert.equal(agentProviderForConnection("xai"), "xai");
  assert.equal(agentProviderForConnection("custom:11111111-1111-4111-8111-111111111111"), "custom");
});

const pg = new PGlite();
function sqlFor(db: Pick<PGlite, "query"> & Partial<Pick<PGlite, "transaction">>): Sql {
  const sql = (async (parts: TemplateStringsArray, ...args: unknown[]) => (await db.query(parts.reduce((all, part, i) => all + (i ? `$${i}` : "") + part, ""), args)).rows) as Sql;
  sql.query = async <T = Record<string, unknown>>(query: string, args: unknown[] = []) => (await db.query(query, args)).rows as T[];
  if (db.transaction) sql.transaction = work => db.transaction!(tx => work(sqlFor(tx)));
  return sql;
}
const sql = sqlFor(pg);
const NOW = Date.parse("2026-11-26T12:00:00.000Z");
let serial = 0;
const signal = () => new AbortController().signal;
const options = { model: "grok-fixture-exact", temperature: 0.2, max_tokens: 500 };
const key = "fixture-key-not-real";
before(async () => {
  await pg.waitReady;
  for (const migration of ["0019_c3_dispatch_controls.sql", "0021_c3_financial_policy.sql"]) await pg.exec(readFileSync(new URL(`../../../migrations/${migration}`, import.meta.url), "utf8"));
});
after(async () => pg.close());

async function owner(changes: Partial<FinancialPolicy> = {}) {
  const id = `agent-budget-owner-${++serial}`;
  assert.deepEqual(await saveFinancialPolicy(id, {
    ...structuredClone(DEFAULT_FINANCIAL_POLICY), enabled: true, expectedRevision: 0,
    dailyLimitMicros: 10_000_000, weeklyLimitMicros: 10_000_000, monthlyLimitMicros: 10_000_000,
    taskLimitMicros: 10_000_000, approvalAboveMicros: 10_000_000,
    ceilings: [{ provider: "xai", model: options.model, ceilingMicros: 250_000, expiresAt: "2027-12-31T00:00:00.000Z", note: "Fixture owner ceiling", basis: "owner_estimate" }],
    ...changes,
  }, sql), { ok: true });
  return id;
}
function adapter(ownerId: string, overrides: AgentDispatchDependencies = {}, identity: { operationId?: string; taskId?: string; projectId?: string } = {}, dispatchSignal: AbortSignal = signal()) {
  return createBudgetedAgentModel({ ownerId, apiKey: key, signal: dispatchSignal, options, operationId: `agent-run-${++serial}`, projectId: "project-fixture", ...identity }, {
    halt: async () => "off", memory: async () => ({ ok: true }), catalogue: async () => ({ ok: true }), resolveKey: () => ({ ok: true, key }),
    reserve: (id, context) => reserveOwnerDispatch(id, sql, NOW, context),
    settle: (id, reservationId, receipt) => settleOwnerDispatch(id, reservationId, receipt, sql),
    fetchImpl: async () => { throw new Error("No network is allowed in this fixture."); },
    ...overrides,
  });
}
async function run(controller: ReturnType<typeof adapter>, goal = "List the current projects", execute?: Parameters<typeof runBoundedAgent>[0]["execute"]) {
  const ws = emptyWorkspace();
  ws.projects = [{ id: "project-fixture", name: "Saved project", description: "", createdAt: "2026-01-01T00:00:00.000Z" }];
  return controller.finish(await runBoundedAgent({ ws, goal, model: controller.model, signal: signal(), autonomy: "ask", halted: false, approved: true, execute }));
}
function reply(text = "Fixture answer") { return Response.json({ model: "grok-fixture-reported", choices: [{ message: { content: text } }], usage: { prompt_tokens: 20, completion_tokens: 4, cost: 0.001 } }, { headers: { "x-request-id": "provider-fixture-receipt" } }); }

test("agent model response streaming is canceled when the configured byte cap is crossed", async () => {
  const id = await owner();
  let canceled = false;
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++;
      controller.enqueue(new Uint8Array(pulls === 1 ? 2_000_000 : 1));
      if (pulls === 2) controller.enqueue(new Uint8Array(100_000));
    },
    cancel() { canceled = true; },
  });
  const controller = adapter(id, { fetchImpl: async () => new Response(stream, { status: 200 }) });
  await assert.rejects(controller.model({ messages: [{ role: "user", content: "Answer" }], signal: signal() }), /could not be confirmed/i);
  assert.equal(pulls, 2);
  assert.equal(canceled, true);
  assert.equal(controller.finish({ ok: false, text: "", log: [] }).modelRounds[0]?.state, "unknown");
});

test("text-only model routes do not require tool support or send any tool definitions", async () => {
  const id = await owner();
  let requirements: { images: number; outputTokens: number; tools: boolean } | null = null;
  const sentBodies: Record<string, unknown>[] = [];
  const controller = createBudgetedAgentModel({ ownerId: id, apiKey: key, signal: signal(), options, includeBuiltinTools: false }, {
    halt: async () => "off", memory: async () => ({ ok: true }),
    catalogue: async (_ownerId, _model, received) => { requirements = received; return { ok: true }; },
    resolveKey: () => ({ ok: true, key }),
    reserve: (ownerId, context) => reserveOwnerDispatch(ownerId, sql, NOW, context),
    settle: (ownerId, reservationId, receipt) => settleOwnerDispatch(ownerId, reservationId, receipt, sql),
    fetchImpl: async (_url, init) => { sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>); return reply(); },
  });
  const result = await controller.model({ messages: [{ role: "user", content: "Give a concise explanation." }], signal: signal() });
  assert.equal(result.text, "Fixture answer");
  assert.deepEqual(requirements, { images: 0, outputTokens: options.max_tokens, tools: false });
  assert.equal(sentBodies.length, 1);
  assert.deepEqual(sentBodies[0]?.tools, []);
  assert.equal(sentBodies[0]?.tool_choice, "none");
});

function toolReply() { return Response.json({ model: options.model, choices: [{ message: { content: "", tool_calls: [{ id: "call-projects", function: { name: "list_projects", arguments: "{}" } }] } }] }); }

test("initial monetary denial makes zero calls and preserves exact operation identity for review", async () => {
  const id = await owner({ approvalAboveMicros: 0 });
  let calls = 0;
  const deps = { fetchImpl: async () => { calls++; return reply(); } };
  const first = await run(adapter(id, deps, { operationId: "same-reviewed-agent" }), "Exact original goal");
  assert.equal(first.ok, false);
  assert.equal(first.dispatched, false);
  assert.ok(first.approvalId);
  assert.equal(first.operationId, "same-reviewed-agent");
  assert.equal(first.modelRounds[0]!.state, "not_sent");
  assert.equal(calls, 0);
  assert.equal((await readDispatchPolicy(id, sql, NOW)).usedToday, 0);
  await approveFinancialRequest(id, first.approvalId!, true, sql, NOW);
  const changed = await run(adapter(id, deps, { operationId: first.operationId }), "Different goal cannot inherit approval");
  assert.equal(changed.dispatched, false);
  assert.notEqual(changed.approvalId, first.approvalId);
  assert.equal(calls, 0);
  const exact = await run(adapter(id, deps, { operationId: first.operationId }), "Exact original goal");
  assert.equal(exact.ok, true);
  assert.equal(calls, 1);
  assert.equal(exact.dispatched, undefined);
  assert.equal(exact.modelRounds[0]!.reportedModel, "grok-fixture-reported");
  const ledger = (await readFinancialSnapshot(id, sql, NOW)).ledger;
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0]!.state, "unknown");
  assert.equal(ledger[0]!.actualMicros, null, "xAI-shaped token/cost data is not an established USD receipt");
});

test("every model round reserves separately under the same project and task; a later cap preserves the tool log", async () => {
  const id = await owner({ taskLimitMicros: 400_000 });
  let calls = 0;
  const controller = adapter(id, { fetchImpl: async (_url, init) => {
    calls++;
    assert.equal(JSON.parse(String(init?.body)).model, options.model);
    return toolReply();
  } }, { operationId: "bounded-agent", taskId: "shared-agent-task", projectId: "original-project" });
  const result = await run(controller);
  assert.equal(result.ok, false);
  assert.match(result.error!, /task/i);
  assert.equal(calls, 1);
  assert.equal(result.dispatched, undefined);
  assert.equal(result.approvalId, undefined);
  assert.equal(result.retryable, false);
  assert.equal(result.log.length, 1);
  assert.equal(result.log[0]!.tool, "list_projects");
  assert.equal(result.log[0]!.ok, true);
  assert.deepEqual(result.modelRounds.map(row => [row.operationId, row.state]), [["bounded-agent:agent-model-1", "responded"], ["bounded-agent:agent-model-2", "not_sent"]]);
  const snapshot = await readFinancialSnapshot(id, sql, NOW);
  assert.equal(snapshot.ledger.length, 1);
  assert.equal(snapshot.ledger[0]!.taskId, "shared-agent-task");
  assert.equal(snapshot.ledger[0]!.projectId, "original-project");
  assert.equal(snapshot.totals.dayMicros, 250_000);
});

test("two successful rounds have distinct immutable digests and unknown-cost holds, without provider fallback", async () => {
  const id = await owner();
  let calls = 0;
  const result = await run(adapter(id, { fetchImpl: async (url, init) => {
    assert.equal(url, "https://api.x.ai/v1/chat/completions");
    assert.equal(init?.redirect, "error");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, options.model);
    return ++calls === 1 ? toolReply() : reply();
  } }));
  assert.equal(result.ok, true);
  assert.equal(result.text, "Fixture answer");
  assert.equal(result.log.length, 1);
  assert.equal(calls, 2);
  assert.equal(result.modelRounds[1]!.requestId, "provider-fixture-receipt");
  assert.deepEqual(result.modelRounds[1]!.usage, { prompt_tokens: 20, completion_tokens: 4 });
  const snapshot = await readFinancialSnapshot(id, sql, NOW);
  assert.equal(snapshot.ledger.length, 2);
  const hashes = await sql<{ request_hash: string }>`select request_hash from mind_financial_ledger where user_id=${id}`;
  assert.equal(new Set(hashes.map(row => row.request_hash)).size, 2);
  assert.equal(new Set(snapshot.ledger.map(row => row.taskId)).size, 1);
  assert.ok(snapshot.ledger.every(row => row.state === "unknown" && row.actualMicros === null));
  assert.equal(snapshot.totals.dayMicros, 500_000);
  assert.equal((await readDispatchPolicy(id, sql, NOW)).usedToday, 2);
});

for (const loss of ["halt", "privacy", "catalogue", "credential"] as const) test(`a changed ${loss} between model rounds prevents the next provider dispatch`, async () => {
  const id = await owner();
  let changed = false, calls = 0;
  const savedContextChecks: boolean[] = [];
  const result = await run(adapter(id, {
    halt: async () => changed && loss === "halt" ? "on" : "off",
    memory: async (_owner, used) => { savedContextChecks.push(used); return changed && used && loss === "privacy" ? { ok: false, error: "Saved memory is suspended." } : { ok: true }; },
    catalogue: async () => changed && loss === "catalogue" ? { ok: false, error: "Selected model is no longer available." } : { ok: true },
    resolveKey: () => ({ ok: true, key: changed && loss === "credential" ? "different-fixture-key" : key }),
    fetchImpl: async () => { calls++; return toolReply(); },
  }), undefined, async () => { changed = true; return { ok: true, lines: ["Saved project"] }; });
  assert.equal(result.ok, false);
  assert.equal(calls, 1);
  assert.equal(result.log[0]!.detail, "Saved project");
  assert.equal(result.modelRounds[1]!.state, "not_sent");
  assert.equal(result.dispatched, undefined);
  if (loss === "privacy") assert.ok(savedContextChecks.includes(true));
  assert.equal((await readFinancialSnapshot(id, sql, NOW)).ledger.length, 1);
});

test("a stop change during reservation releases known-unsent cost but cannot replay a closed operation", async () => {
  const id = await owner();
  let halted = false, calls = 0;
  const result = await run(adapter(id, {
    halt: async () => halted ? "on" : "off",
    reserve: async (ownerId, context) => { const reservation = await reserveOwnerDispatch(ownerId, sql, NOW, context); halted = true; return reservation; },
    fetchImpl: async () => { calls++; return reply(); },
  }));
  assert.equal(result.ok, false);
  assert.equal(result.dispatched, false);
  assert.equal(result.retryable, false);
  assert.equal(calls, 0);
  const snapshot = await readFinancialSnapshot(id, sql, NOW);
  assert.equal(snapshot.ledger[0]!.state, "released");
  assert.equal(snapshot.totals.dayMicros, 0);
});

test("an ambiguous fetch stays unknown and the same operation cannot call the provider again", async () => {
  const id = await owner();
  let calls = 0;
  const dependencies = { fetchImpl: async () => { calls++; throw new Error("Simulated connection loss after request dispatch"); } };
  const identity = { operationId: "unknown-agent-operation" };
  const first = await run(adapter(id, dependencies, identity));
  assert.equal(first.ok, false);
  assert.equal(first.dispatched, undefined);
  assert.equal(first.retryable, false);
  assert.equal(first.modelRounds[0]!.state, "unknown");
  const next = await run(adapter(id, dependencies, identity));
  assert.equal(next.ok, false);
  assert.equal(calls, 1);
  const snapshot = await readFinancialSnapshot(id, sql, NOW);
  assert.equal(snapshot.ledger[0]!.state, "unknown");
  assert.equal(snapshot.totals.dayMicros, 250_000);
});

test("settlement outage does not hide an already delivered answer or release its hold", async () => {
  const id = await owner();
  const result = await run(adapter(id, { fetchImpl: async () => reply(), settle: async () => { throw new Error("Fixture settlement outage"); } }));
  assert.equal(result.ok, true);
  assert.equal(result.text, "Fixture answer");
  assert.equal(result.modelRounds[0]!.state, "responded");
  const snapshot = await readFinancialSnapshot(id, sql, NOW);
  assert.equal(snapshot.totals.dayMicros, 250_000);
  assert.equal(snapshot.ledger[0]!.actualMicros, null);
});

test("the HTTP agent mounts the guarded per-round adapter and returns receipts without bypass fetch", () => {
  const source = readFileSync(new URL("./agent-run.server.ts", import.meta.url), "utf8");
  assert.match(source, /createBudgetedAgentModel\(/);
  assert.match(source, /model: budgeted\.model/);
  assert.match(source, /budgeted\.finish\(await runBoundedAgent\(/);
  assert.match(source, /\.\.\.result/);
  assert.doesNotMatch(source, /fetch\("https:\/\/api\.x\.ai/);
});

test("server-managed Groq dispatch uses the selected Groq model, exact endpoint and tool schema", async () => {
  const controller = createBudgetedAgentModel({
    ownerId: "groq-agent-fixture-owner", apiKey: "fixture-groq-key", signal: signal(), provider: "groq",
    options: { model: "llama-3.3-70b-versatile", temperature: 0.2, max_tokens: 500 }, operationId: "groq-agent-fixture",
    extraTools: [{ name: "mcp_docs_search", description: "Read-only docs search", parameters: { type: "object", properties: { query: { type: "string" } } }, run: async () => ({ ok: true, text: "docs" }) }],
    includeBuiltinTools: false,
  }, {
    halt: async () => "off", memory: async () => ({ ok: true }), catalogue: async (_owner, model, requirements) => {
      assert.equal(model, "llama-3.3-70b-versatile"); assert.equal(requirements.tools, true); return { ok: true };
    },
    resolveKey: () => ({ ok: true, key: "fixture-groq-key" }), reserve: async () => ({ ok: true, reservationId: "groq-reservation" }), settle: async () => {},
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://api.groq.com/openai/v1/chat/completions");
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-groq-key");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, "llama-3.3-70b-versatile");
      assert.deepEqual(body.tools.map((tool: { function: { name: string } }) => tool.function.name), ["mcp_docs_search"]);
      return Response.json({ model: "llama-3.3-70b-versatile", choices: [{ message: { content: "Groq fixture answer" } }] }, { headers: { "x-request-id": "groq-request-fixture" } });
    },
  });
  const answer = await controller.model({ messages: [{ role: "user", content: "Search docs" }], signal: signal() });
  assert.equal(answer.text, "Groq fixture answer");
  const receipt = controller.finish({ ok: true, text: answer.text, log: [] }).modelRounds[0]!;
  assert.equal(receipt.provider, "groq");
  assert.equal(receipt.requestId, "groq-request-fixture");
});

test("the interactive HTTP agent requires the owner-saved Groq BYOK connection and never uses a global key", () => {
  const source = readFileSync(new URL("./agent-run.server.ts", import.meta.url), "utf8");
  assert.match(source, /"grok", "groq", "openai", "nemotron", "openrouter"/);
  assert.match(source, /agentProvider === "groq" && !savedProviderSelection/);
  assert.match(source, /owner.s encrypted API connection/i);
  assert.doesNotMatch(source, /process\.env\.GROQ_API_KEY/);
  assert.doesNotMatch(source, /GROQ_AGENT_MODEL/);
  assert.match(source, /agentProvider !== "openrouter"/);
});

test("the free Nemotron agent route uses OpenRouter tools with no provider fallback", async () => {
  let called = false;
  const controller = createBudgetedAgentModel({
    ownerId: "nemotron-fixture-owner", apiKey: "fixture-openrouter-key", signal: signal(), provider: "openrouter",
    options: { model: "nvidia/nemotron-3.5-lightning:free", temperature: 0.2, max_tokens: 500 }, operationId: "nemotron-fixture",
  }, {
    halt: async () => "off", memory: async () => ({ ok: true }), catalogue: async () => ({ ok: true }),
    resolveKey: () => ({ ok: true, key: "fixture-openrouter-key" }), reserve: async () => ({ ok: true, reservationId: "reservation" }), settle: async () => {},
    fetchImpl: async (url, init) => {
      called = true;
      assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, "nvidia/nemotron-3.5-lightning:free");
      assert.ok(Array.isArray(body.tools));
      return Response.json({ model: body.model, choices: [{ message: { content: "Fixture Nemotron answer" } }] });
    },
  });
  const answer = await controller.model({ messages: [{ role: "user", content: "Use a tool if needed" }], signal: signal() });
  assert.equal(answer.text, "Fixture Nemotron answer");
  assert.equal(called, true);
  assert.equal(controller.finish({ ok: true, text: answer.text, log: [] }).modelRounds[0]?.provider, "openrouter");
});

test("OpenAI tool-capable model runs the same bounded connected read tool loop", async () => {
  let calls = 0, reservations = 0;
  const toolName = "mcp_gmail_list_messages";
  const extraTools = [{
    name: toolName,
    description: "Read-only connected tool on Gmail: list inbox messages",
    parameters: { type: "object", properties: { query: { type: "string" } }, additionalProperties: false },
    run: async (args: Record<string, unknown>) => {
      assert.equal(args.query, "unread");
      return { ok: true, text: "Two unread messages." };
    },
  }];
  const controller = createBudgetedAgentModel({
    ownerId: "openai-agent-fixture-owner",
    apiKey: "fixture-openai-key",
    signal: signal(),
    provider: "openai",
    options: { model: "gpt-fixture-tools", temperature: 0.2, max_tokens: 500 },
    operationId: "openai-connected-tool-loop",
    extraTools,
    includeBuiltinTools: false,
  }, {
    halt: async () => "off",
    memory: async () => ({ ok: true }),
    catalogue: async () => ({ ok: true }),
    resolveKey: () => ({ ok: true, key: "fixture-openai-key" }),
    reserve: async () => ({ ok: true, reservationId: `openai-reservation-${++reservations}` }),
    settle: async () => {},
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://api.openai.com/v1/chat/completions");
      assert.equal(init?.redirect, "error");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, "gpt-fixture-tools");
      assert.equal(body.tools[0].function.name, toolName);
      calls++;
      if (calls === 1) return Response.json({
        model: "gpt-fixture-tools-reported",
        choices: [{ message: { content: "", tool_calls: [{
          id: "call-openai-gmail-1",
          type: "function",
          function: { name: toolName, arguments: '{"query":"unread"}' },
        }] } }],
      }, { headers: { "x-request-id": "openai-tool-round-1" } });
      const toolResult = body.messages.find((message: { role: string; tool_call_id?: string }) =>
        message.role === "tool" && message.tool_call_id === "call-openai-gmail-1");
      assert.ok(toolResult, "the OpenAI tool_call_id and the tool result must round-trip");
      assert.equal(toolResult.content, "Two unread messages.");
      return Response.json({
        model: "gpt-fixture-tools-reported",
        choices: [{ message: { content: "There are two unread messages.", tool_calls: [] } }],
      }, { headers: { "x-request-id": "openai-tool-round-2" } });
    },
  });
  const result = controller.finish(await runBoundedAgent({
    ws: emptyWorkspace(),
    goal: "Find my unread emails in Gmail",
    model: controller.model,
    signal: signal(),
    autonomy: "ask",
    halted: false,
    approved: true,
    extraTools,
    includeBuiltinTools: false,
    initialMessages: [{ role: "user", content: "Find my unread emails in Gmail" }],
  }));
  assert.equal(result.ok, true);
  assert.equal(result.text, "There are two unread messages.");
  assert.equal(calls, 2);
  assert.deepEqual(result.modelRounds.map(row => row.provider), ["openai", "openai"]);
  assert.deepEqual(result.modelRounds.map(row => row.requestId), ["openai-tool-round-1", "openai-tool-round-2"]);
  assert.equal(result.log.length, 1);
  assert.equal(result.log[0]!.tool, toolName);
  assert.equal(result.log[0]!.ok, true);
});

test("Groq agent dispatch refuses global credentials and requires an owner-saved BYOK connection", async t => {
  const priorGroqKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "synthetic-global-groq-key";
  t.after(() => { if (priorGroqKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = priorGroqKey; });
  let calls = 0, reservations = 0;
  const controller = createBudgetedAgentModel({
    ownerId: "groq-agent-fixture-owner",
    apiKey: "fixture-global-key-that-must-not-be-used",
    signal: signal(),
    provider: "groq",
    options: { model: "llama-fixture", temperature: 0.2, max_tokens: 500 },
    operationId: "groq-global-key-refusal",
    includeBuiltinTools: false,
  }, {
    halt: async () => "off",
    memory: async () => ({ ok: true }),
    catalogue: async () => ({ ok: true }),
    reserve: async () => { reservations++; return { ok: true, reservationId: "must-not-reserve" }; },
    settle: async () => {},
    fetchImpl: async () => { calls++; throw new Error("The global key route must never dispatch."); },
  });
  const result = controller.finish(await runBoundedAgent({
    ws: emptyWorkspace(),
    goal: "Answer with the selected Groq connection",
    model: controller.model,
    signal: signal(),
    autonomy: "ask",
    halted: false,
    approved: true,
    includeBuiltinTools: false,
    initialMessages: [{ role: "user", content: "Answer with the selected Groq connection" }],
  }));
  assert.equal(result.ok, false);
  assert.match(result.error || result.text, /owner-saved encrypted provider connection/);
  assert.equal(calls, 0);
  assert.equal(reservations, 0);
});


for (const change of ["scope", "removed", "replacement", "moved", "archived", "edited", "permission", "unchanged", "unrelated"] as const) test(`V-006 retained note: ${change} during second reservation is checked before dispatch`, async () => {
  const id = await owner();
  const ws = emptyWorkspace();
  ws.memories = [{ id: "note-fixture", scope: "chat", chatId: "chat-fixture", projectId: "project-fixture", text: "Synthetic retained note", source: "fixture", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", archived: false, versions: [] }];
  const current = structuredClone(ws);
  let allowed = true, reservations = 0, calls = 0;
  const controller = adapter(id, {
    reserve: async (ownerId, context) => {
      const reservation = await reserveOwnerDispatch(ownerId, sql, NOW, context);
      if (++reservations === 2) {
        if (change === "scope") allowed = false;
        if (change === "removed") current.memories = [];
        if (change === "replacement") current.memories[0]!.id = "different-note";
        if (change === "moved") current.memories[0]!.projectId = "different-project";
        if (change === "archived") current.memories[0]!.archived = true;
        if (change === "edited") current.memories[0]!.text = "Edited synthetic note";
        if (change === "permission") current.toolPermissions = { ...current.toolPermissions, search_notes: false };
        if (change === "unrelated") current.toolPermissions = { ...current.toolPermissions, list_projects: false };
      }
      return reservation;
    },
    fetchImpl: async (_url, init) => {
      if (++calls === 1) return Response.json({ choices: [{ message: { content: "", tool_calls: [{ id: "call-notes", function: { name: "search_notes", arguments: '{"query":"synthetic"}' } }] } }] });
      assert.match(String(init?.body), /Synthetic retained note/);
      return reply();
    },
  });
  const result = controller.finish(await runBoundedAgent({
    ws, goal: "Read the synthetic note", model: controller.model, signal: signal(), autonomy: "ask", halted: false, approved: true,
    beforeStep: async () => {
      if (!allowed) throw new Error("Fixture chat scope revoked");
      Object.assign(ws, structuredClone(current));
    },
  }));
  const permitted = change === "unchanged" || change === "unrelated";
  assert.equal(result.ok, permitted);
  assert.equal(calls, permitted ? 2 : 1);
  assert.equal(result.modelRounds[0]!.state, "responded");
  assert.equal(result.modelRounds[1]!.state, permitted ? "responded" : "not_sent");
  const snapshot = await readFinancialSnapshot(id, sql, NOW);
  assert.equal(snapshot.ledger.find(row => row.operationId === result.modelRounds[1]!.operationId)?.state, permitted ? "unknown" : "released");
  assert.equal(snapshot.totals.dayMicros, permitted ? 500_000 : 250_000);
  if (!permitted) assert.equal(result.retryable, false);
});

test("V-006 first reservation scope revoke settles known-unsent without provider fetch", async () => {
  const id = await owner();
  let allowed = true, calls = 0;
  const controller = adapter(id, {
    reserve: async (ownerId, context) => {
      const reservation = await reserveOwnerDispatch(ownerId, sql, NOW, context);
      allowed = false;
      return reservation;
    },
    fetchImpl: async () => { calls++; return reply(); },
  });
  const result = controller.finish(await runBoundedAgent({
    ws: emptyWorkspace(), goal: "Fixture goal", model: controller.model, signal: signal(), autonomy: "ask", halted: false, approved: true,
    beforeStep: async () => { if (!allowed) throw new Error("Fixture scope revoked"); },
  }));
  assert.equal(result.ok, false);
  assert.equal(result.dispatched, false);
  assert.equal(calls, 0);
  assert.equal(result.modelRounds[0]!.state, "not_sent");
  const snapshot = await readFinancialSnapshot(id, sql, NOW);
  assert.equal(snapshot.ledger[0]!.state, "released");
  assert.equal(snapshot.totals.dayMicros, 0);
});

for (const target of [1, 2] as const) {
  for (const change of ["on", "unknown", "throw", "unchanged"] as const) test(`V-006 final stop fence: ${change} during context refresh after reservation ${target}`, async () => {
    const id = await owner();
    const ws = emptyWorkspace();
    ws.memories = [{ id: "note-fixture", scope: "chat", chatId: "chat-fixture", projectId: "project-fixture", text: "Synthetic retained note", source: "fixture", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", archived: false, versions: [] }];
    let halt: "on" | "off" | "unknown" = "off";
    let unavailable = false, injected = false, reservations = 0, calls = 0;
    const controller = adapter(id, {
      halt: async () => { if (unavailable) throw new Error("Fixture stop-state read failed"); return halt; },
      reserve: async (ownerId, context) => {
        const reservation = await reserveOwnerDispatch(ownerId, sql, NOW, context);
        reservations++;
        return reservation;
      },
      fetchImpl: async (_url, init) => {
        calls++;
        if (target === 2 && calls === 1) return Response.json({ choices: [{ message: { content: "", tool_calls: [{ id: "call-notes", function: { name: "search_notes", arguments: '{"query":"synthetic"}' } }] } }] });
        if (target === 2) assert.match(String(init?.body), /Synthetic retained note/);
        return reply();
      },
    });
    const result = controller.finish(await runBoundedAgent({
      ws, goal: "Read the synthetic note", model: controller.model, signal: signal(), autonomy: "ask", halted: false, approved: true,
      beforeStep: async () => {
        // Model the route's earlier stop check, then an awaited scoped read.
        assert.equal(halt, "off");
        await Promise.resolve();
        if (reservations === target && !injected) {
          injected = true;
          if (change === "on" || change === "unknown") halt = change;
          if (change === "throw") unavailable = true;
        }
      },
    }));
    const permitted = change === "unchanged";
    assert.equal(injected, true);
    assert.equal(result.ok, permitted);
    assert.equal(calls, permitted ? target : target - 1);
    assert.equal(result.modelRounds.length, target);
    assert.equal(result.modelRounds[target - 1]!.state, permitted ? "responded" : "not_sent");
    if (target === 2) assert.equal(result.modelRounds[0]!.state, "responded");
    if (!permitted) {
      assert.equal(result.dispatched, target === 1 ? false : undefined);
      assert.equal(result.retryable, false);
      assert.match(result.error!, change === "on" ? /Emergency stop is on/ : change === "unknown" ? /state is unavailable/ : /could not be checked/);
    }
    const snapshot = await readFinancialSnapshot(id, sql, NOW);
    assert.equal(snapshot.ledger.find(row => row.operationId === result.modelRounds[target - 1]!.operationId)?.state, permitted ? "unknown" : "released");
    assert.equal(snapshot.totals.dayMicros, (permitted ? target : target - 1) * 250_000);
  });
}

test("an open provider breaker refuses the agent round before any fetch and settles it as not_sent", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const id = await owner();
  const now = NOW;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const circuitKey = `owner:${id}:grok`;
  circuits.failure(circuitKey, { status: 503 });
  assert.equal(circuits.snapshot(circuitKey)?.state, "open");
  let calls = 0;
  const result = await run(adapter(id, {
    circuits, now: () => now,
    fetchImpl: async () => { calls++; return reply(); },
  }));
  assert.equal(result.ok, false);
  assert.equal(calls, 0, "the open breaker must refuse before any provider fetch");
  assert.equal(result.modelRounds[0]!.state, "not_sent");
  assert.equal(result.dispatched, false);
  assert.match(result.error || "", /paused after repeated upstream failures/);
  const snapshot = await readFinancialSnapshot(id, sql, NOW);
  assert.equal(snapshot.ledger[0]!.state, "released", "a not-sent refusal must release the reservation");
  assert.equal(snapshot.totals.dayMicros, 0);
});

test("an agent provider outage opens the owner breaker and a non-retryable refusal resolves it", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const id = await owner();
  let now = NOW;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const circuitKey = `owner:${id}:grok`;
  let status = 503;
  const controller = adapter(id, { circuits, now: () => now, fetchImpl: async () => new Response("{}", { status }) });
  const failed = await run(controller);
  assert.equal(failed.ok, false);
  assert.equal(circuits.snapshot(circuitKey)?.state, "open", "a 503 records a breaker failure");
  now += 6_000;
  status = 422;
  const refused = await run(controller);
  assert.equal(refused.ok, false);
  assert.equal(circuits.snapshot(circuitKey)?.state, "closed", "a 422 refusal means the provider answered");
});

test("saved-BYOK agent rounds share the owner custom breaker with chat", () => {
  const source = readFileSync(new URL("./agent-model-dispatch.server.ts", import.meta.url), "utf8");
  assert.match(source, /circuits, circuitKey: "owner:" \+ input\.ownerId \+ ":custom:" \+ input\.savedProviderSelection\.id/);
});

test("a local agent dispatch callback throw is not an upstream outage and sends nothing", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const id = await owner();
  const now = NOW;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const circuitKey = `owner:${id}:grok`;
  let fetches = 0;
  const controller = adapter(id, {
    circuits, now: () => now,
    onDispatch: () => { throw new Error("usage journal unavailable"); },
    fetchImpl: async () => { fetches++; return reply(); },
  });
  const result = await run(controller);
  assert.equal(result.ok, false);
  assert.equal(result.dispatched, false, "nothing reached the provider");
  assert.equal(fetches, 0, "a local callback throw happens before any request");
  assert.equal(result.modelRounds[0]?.state, "not_sent");
  assert.equal(circuits.snapshot(circuitKey)?.state, "closed", "a local callback throw is not an outage");
  const snapshot = await readFinancialSnapshot(id, sql, NOW);
  assert.equal(snapshot.ledger[0]?.state, "released", "a not-sent refusal must release the reservation");
});

test("a saved-BYOK agent callback throw leaves the round not_sent instead of an unknown dispatch", async () => {
  const { getSql } = await import("../db.ts");
  const { encryptSecret } = await import("./connectors/crypto.ts");
  const id = await owner();
  const prior = process.env.CONNECTOR_TOKEN_SECRET;
  process.env.CONNECTOR_TOKEN_SECRET = "agent-saved-byok-fixture-secret";
  try {
    const providerId = "11111111-1111-4111-8111-111111111111";
    const model = "fixture/model:free";
    const sqlx = await getSql();
    await sqlx.query(
      "insert into mind_ai_providers (user_id, id, label, base_url, key_ciphertext, default_model, models, status, last_error, model_profiles, model_capabilities) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10::jsonb,$11::jsonb) on conflict (user_id, id) do update set base_url=$4, key_ciphertext=$5, default_model=$6, models=$7::jsonb, status=$8, last_error=$9, model_profiles=$10::jsonb, model_capabilities=$11::jsonb",
      [id, providerId, "Saved BYOK", "https://api.groq.com/openai/v1", encryptSecret("saved-fixture-key").ciphertext, model, JSON.stringify([model]), "catalogued", "",
       JSON.stringify({ [model]: { id: model, inputModalities: ["text"], outputModalities: ["text"], contextTokens: 8192, promptPrice: 0, completionPrice: 0, supportsTools: true } }),
       JSON.stringify({ [model]: { imageInput: "unsupported", source: "catalogue", reasoningLevels: [], maxOutputTokens: 2048, contextWindowTokens: 8192, limitsSource: "catalogue" } })],
    );
    let fetches = 0;
    const controller = createBudgetedAgentModel({ ownerId: id, apiKey: key, signal: signal(), options, operationId: `agent-run-${++serial}`, projectId: "project-fixture", savedProviderSelection: { id: providerId, model } }, {
      halt: async () => "off", memory: async () => ({ ok: true }),
      catalogue: async () => ({ ok: true }),
      resolveKey: () => ({ ok: true, key }),
      reserve: (ownerId, context) => reserveOwnerDispatch(ownerId, sql, NOW, context),
      settle: (ownerId, reservationId, receipt) => settleOwnerDispatch(ownerId, reservationId, receipt, sql),
      onDispatch: () => { throw new Error("usage journal unavailable"); },
      fetchImpl: async () => { fetches++; return reply(); },
    });
    const ws = emptyWorkspace();
    ws.projects = [{ id: "project-fixture", name: "Saved project", description: "", createdAt: "2026-01-01T00:00:00.000Z" }];
    const result = controller.finish(await runBoundedAgent({ ws, goal: "List the current projects", model: controller.model, signal: signal(), autonomy: "ask", halted: false, approved: true }));
    assert.equal(result.ok, false);
    assert.equal(fetches, 0, "a local callback throw happens before any provider request");
    assert.equal(result.dispatched, false, "a local callback throw must not count as a dispatch");
    assert.equal(result.modelRounds[0]?.state, "not_sent", "the round was never sent");
    assert.notEqual(result.retryable, false, "a not-sent refusal stays retryable");
  } finally {
    if (prior === undefined) delete process.env.CONNECTOR_TOKEN_SECRET; else process.env.CONNECTOR_TOKEN_SECRET = prior;
  }
});

test("an agent body abort normalized to TypeError retains its TimeoutError breaker outcome", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const id = await owner();
  let now = NOW;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const circuitKey = `owner:${id}:grok`;
  circuits.failure(circuitKey, { status: 503 });
  now += 6_000;
  const controller = new AbortController();
  const dispatch = adapter(id, {
    circuits, now: () => now,
    fetchImpl: (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => {
        controller.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      },
    })) as unknown as typeof fetch,
  }, {}, controller.signal);
  const result = await run(dispatch);
  assert.equal(result.ok, false);
  assert.equal(circuits.snapshot(circuitKey)?.state, "open", "normalized body abort with TimeoutError reason must reopen the trial");
});

test("an agent body-read timeout records an outage instead of a reachable answer", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const id = await owner();
  let now = NOW;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const circuitKey = `owner:${id}:grok`;
  circuits.failure(circuitKey, { status: 503 });
  assert.equal(circuits.snapshot(circuitKey)?.state, "open");
  now += 6_000;
  const controller = adapter(id, {
    circuits, now: () => now,
    fetchImpl: (async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    })) as unknown as typeof fetch,
  });
  const result = await run(controller);
  assert.equal(result.ok, false);
  assert.equal(circuits.snapshot(circuitKey)?.state, "open", "a 2xx body-read timeout must record a breaker failure, not close the trial");
});
