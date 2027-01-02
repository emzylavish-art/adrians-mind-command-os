import { readBearerToken } from "../auth/bearer.ts";
import * as githubTurn from "./github-turn.ts";
import { withExecutionReceipts } from "./execution-response.ts";
import { providerResponse, consultationResponse } from "./provider-response.ts";
import { validatePrimaryConfiguration } from "./turn-primary-selection.ts";
import { toNativeProviderTurns } from "./ai-provider-native.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { readJsonObjectBody } from "./request-body.ts";
import { parseModeInstruction } from "./mode-instructions.ts";
import { decideRequestIsolation } from "./request-guard.ts";
import { recoverableTurnResponse, readTurnRecovery } from "./turn-recovery.ts";
import { turnErrorCode } from "./turn-error.ts";
import { turnOperationExpiry } from "./turn-receipt.ts";
import { trackUsageResponse } from "./usage-ledger.server.ts";
import type { UsageReceipt } from "./usage-ledger.ts";
import { usageTotals } from "./usage-ledger.ts";
import { collectConsultHelp, orchestratorInstruction, planModelConsult } from "./model-consult.ts";
import { derivePriorPersonaLabels } from "./persona-router.server.ts";
import { sharedProviderCircuits } from "./integration-resilience.ts";

// Execute the checked-in HTTP handler with isolated account/storage/provider
// boundaries. The response-accounting wrapper and request parsing remain real.
const source = readFileSync(new URL("./turn.server.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("turn.server.ts", source, ts.ScriptTarget.Latest, true);
function declaration(name: string) {
  const node = ast.statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
  assert.ok(node, `Missing actual ${name} handler`);
  return node.getText(ast);
}
const executable = ts.transpileModule(`${declaration("json")}\n${declaration("handleMindTurn")}`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

type FixtureOptions = {
  dispatch: (markDispatched: () => void) => Promise<Response>;
  failWrite?: (attempt: number, receipt: UsageReceipt) => boolean;
};

function fixture(options: FixtureOptions) {
  const operationId = `${Date.now()}-${crypto.randomUUID()}`;
  let retained: { response_body: string; response_status: number; response_type: string } | undefined;
  const sql = async (query: TemplateStringsArray, ...values: unknown[]) => {
    const statement = query.join("?");
    if (statement.includes("select response_body")) {
      assert.deepEqual(values, ["fixture-owner", operationId]);
      return retained ? [retained] : [];
    }
    const storing = statement.includes("set response_body");
    assert.deepEqual(values.slice(-2), ["fixture-owner", operationId]);
    if (storing) retained = { response_body: String(values[0]), response_status: Number(values[1]), response_type: String(values[2]) };
    else assert.match(statement, /update mind_turn_receipt set responded/);
    const retryable = !storing && values[1] === true;
    state.finished.push(retryable);
    state.receipt = retryable ? "retryable" : "responded";
    return [];
  };
  const state = {
    attempts: [] as UsageReceipt[],
    durable: new Map<string, UsageReceipt>(),
    finished: [] as boolean[],
    dispatches: 0,
    providerCalls: 0,
    receipt: "absent" as "absent" | "claimed" | "retryable" | "responded",
  };
  const exported: { handleMindTurn?: (request: Request) => Promise<Response> } = {};
  runInNewContext(executable, {
    exports: exported, Response, Error, Date, crypto, MAX_BODY: 2_500_000,
    require: (specifier: string) => {
      assert.equal(specifier, "../db", "Only the SQL boundary can be imported by this fixture");
      return { getSql: async () => sql };
    },
    decideRequestIsolation, readBearerToken, readJsonObjectBody, turnOperationExpiry, trackUsageResponse, turnErrorCode, readTurnRecovery, recoverableTurnResponse,
    requireUserId: async () => "fixture-owner",
    envCheck: () => ({ ok: true }),
    claimTurn: async (database: unknown, owner: string, id: string) => {
      assert.equal(database, sql); assert.equal(owner, "fixture-owner"); assert.equal(id, operationId);
      if (state.receipt === "responded") return "responded";
      if (state.receipt === "claimed") return "waiting";
      state.receipt = "claimed";
      return "claimed";
    },
    finishTurnReceipt: async (database: unknown, owner: string, id: string, retryable: boolean) => {
      assert.equal(database, sql); assert.equal(owner, "fixture-owner"); assert.equal(id, operationId);
      state.finished.push(retryable);
      state.receipt = retryable ? "retryable" : "responded";
    },
    pruneTurnReceipts: async () => {},
    writeUsageReceipt: async (database: unknown, owner: string, receipt: UsageReceipt) => {
      assert.equal(database, sql); assert.equal(owner, "fixture-owner");
      state.attempts.push(structuredClone(receipt));
      if (options.failWrite?.(state.attempts.length, receipt)) throw new Error("fixture accounting unavailable");
      state.durable.set(receipt.id, structuredClone(receipt));
    },
    dispatchMindTurn: async (_request: Request, owner: string, _body: Record<string, unknown>, markDispatched: (stage: "answer") => void) => {
      assert.equal(owner, "fixture-owner");
      state.dispatches++;
      return options.dispatch(() => { state.providerCalls++; markDispatched("answer"); });
    },
  });
  assert.equal(typeof exported.handleMindTurn, "function");
  return {
    state, operationId,
    send: () => exported.handleMindTurn!(new Request("https://fixture.example/api/mind/turn", {
      method: "POST", headers: { "content-type": "application/json", "x-mind-turn-id": operationId },
      body: JSON.stringify({ text: "fixture request", provider: "gemini", memory: "off", chatId: "fixture-chat" }),
    })),
  };
}

test("C5 actual turn handler refuses dispatch when the initial durable usage write fails and permits retry", async () => {
  const f = fixture({
    failWrite: attempt => attempt === 1,
    dispatch: async mark => { mark(); return Response.json({ ok: true, text: "fixture answer" }); },
  });
  const blocked = await f.send();
  assert.equal(blocked.status, 503);
  assert.equal(blocked.headers.get("x-mind-dispatch"), "none");
  assert.match((await blocked.json()).error, /Execution accounting is unavailable/);
  assert.equal(f.state.dispatches, 0);
  assert.equal(f.state.providerCalls, 0);
  assert.equal(f.state.durable.size, 0);
  assert.deepEqual(f.state.finished, [true]);
  assert.equal(f.state.receipt, "retryable");
  const recovered = await f.send();
  assert.equal(recovered.status, 200);
  assert.equal(recovered.headers.get("x-mind-primary-dispatched"), "1");
  await recovered.text();
  assert.equal(f.state.providerCalls, 1);
  assert.deepEqual(f.state.finished, [true, false]);
});

test("C5 actual turn handler records rejected preflight as undispatched and leaves the same send retryable", async () => {
  let ready = false;
  const f = fixture({ dispatch: async mark => {
    if (!ready) return Response.json({ ok: false, error: "fixture stop status unavailable" }, { status: 503 });
    mark(); return Response.json({ ok: true, text: "fixture answer" });
  } });
  const blocked = await f.send();
  assert.equal(blocked.status, 503);
  assert.equal(blocked.headers.get("x-mind-dispatch"), "none");
  assert.equal(f.state.providerCalls, 0);
  await blocked.text();
  const record = f.state.durable.get(`${f.operationId}/answer`)!;
  assert.equal(record.outcome, "rejected_before_dispatch");
  assert.equal(record.dispatched, false);
  assert.deepEqual(f.state.finished, [true]);
  ready = true;
  const resumed = await f.send();
  assert.equal(resumed.status, 200);
  await resumed.text();
  assert.equal(f.state.providerCalls, 1);
  assert.deepEqual(f.state.finished, [true, false]);
});

test("C5 actual turn handler preserves response bytes after final accounting failure without repeating inference", async () => {
  const bodies = [
    { contentType: "text/event-stream", text: 'event: delta\ndata: {"text":"fixture answer"}\n\nevent: done\ndata: {"text":"fixture answer","model":"fixture-gemini","provider":"gemini","requestId":"fixture-provider-request","usage":{"prompt_tokens":7,"completion_tokens":2}}\n\n' },
    { contentType: "application/json", text: '{"ok":true,"text":"fixture answer","requestId":"fixture-provider-request"}' },
  ];
  for (const body of bodies) {
    const f = fixture({
      failWrite: attempt => attempt > 1,
      dispatch: async mark => {
        mark();
        return new Response(body.text, { headers: { "content-type": body.contentType, "x-request-id": "fixture-provider-request" } });
      },
    });
    const delivered = await f.send();
    assert.equal(delivered.status, 200);
    assert.equal(delivered.headers.get("x-mind-dispatch"), "sent");
    assert.equal(delivered.headers.get("x-request-id"), "fixture-provider-request");
    assert.equal(await delivered.text(), body.text, "Accounting failure must preserve every response byte");
    assert.equal(f.state.providerCalls, 1);
    assert.deepEqual(f.state.finished, [false]);
    const durable = f.state.durable.get(`${f.operationId}/answer`)!;
    assert.equal(durable.outcome, "unconfirmed");
    assert.equal(durable.promptTokens, null);
    assert.equal(durable.requestId, null);
    if (body.contentType === "text/event-stream") {
      assert.equal(f.state.attempts.at(-1)?.outcome, "completed", "The real SSE wrapper attempted the final receipt");
      assert.equal(f.state.attempts.at(-1)?.promptTokens, 7);
    }
    const replay = await f.send();
    assert.equal(replay.status, 200);
    assert.equal(replay.headers.get("x-mind-recovered"), "true");
    assert.equal(await replay.text(), body.text);
    assert.equal(f.state.dispatches, 1);
    assert.equal(f.state.providerCalls, 1);
    assert.equal(f.state.durable.get(`${f.operationId}/answer`)?.outcome, "unconfirmed");
  }
});

test("C5 actual orchestration records two helpers and one primary without losing unknown usage", async () => {
  const code = ts.transpileModule(`${declaration("json")}\n${declaration("dispatchMindTurn")}\nexports.dispatch = dispatchMindTurn;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  for (const unknownHelper of [false, true]) {
    const operationId = `fixture-orchestration-${unknownHelper}`;
    const initial: UsageReceipt = { id: `${operationId}/answer`, operationId, stage: "answer", channel: "orchestrator", chatId: "fixture-chat", at: "2026-11-01T00:00:00Z", provider: "custom:fixture:primary", model: "unknown", requestId: null, promptTokens: null, completionTokens: null, outcome: "unconfirmed", dispatched: false };
    const rows = new Map<string, UsageReceipt>([[initial.id, initial]]);
    const calls: string[] = [];
    const exported: { dispatch?: (request: Request, owner: string, body: unknown, mark: () => void, usage: UsageReceipt, record: (row: UsageReceipt) => Promise<void>) => Promise<Response> } = {};
    const record = async (row: UsageReceipt) => { rows.set(row.id, structuredClone(row)); };
    runInNewContext(code, {
      exports: exported, Response, Error, Date, crypto, DEV_USER_ID: "dev-user",
      nativeReadRequest: () => null, savedReadIntent: () => null,
      require: (specifier: string) => { if (specifier === "./github-turn.ts") return githubTurn; if (specifier === "./tool-awareness.server.ts") return { buildOwnerToolAwarenessContext: async () => "" }; assert.equal(specifier, "./halt.server.ts"); return { readHaltState: async () => "off", haltIsOn: async () => false }; },
      consumeSharedMindRateLimit: async () => true, randomUUID: () => operationId,
      process: { env: {} }, ADRIAN_MIND_IDENTITY: "fixture coordinator",
      resolveTurnInstructions: async () => [], instructionContext: () => "", recordLoadedInstructions: async () => {},
      withExecutionReceipts, providerResponse, consultationResponse, validatePrimaryConfiguration, toNativeProviderTurns, sharedProviderCircuits,
      catalogForProvider: () => undefined, validateEnvironmentModel: async () => ({ ok: true }),
      readCheckpoints: () => [],
      directTurnContext: () => ({ ok: true, messages: [{ role: "user", content: "Fixture question" }] }),
      dispatchContext: (identity: unknown) => identity, financialProviderId: (id: string) => id,
      validateHelperConfiguration: async (_owner: string, id: string) => ({ ok: true, provider: id, model: "fixture-" + id }),
      reserveOwnerDispatch: async () => ({ ok: true }), settleDispatchResult: async () => {},
      runSettledDispatch: async (_owner: string, _reservation: unknown, send: () => Promise<unknown>) => send(),
      applyOwnerMemoryPolicy: async (_owner: string, body: Record<string, unknown>) => ({ ok: true, body }),
      assertCurrentMemoryContext: async () => ({ ok: true }), assertOwnerMemoryDispatch: async () => ({ ok: true }),
      turnErrorCode, parseModelControls: () => ({ ok: true, controls: {} }), listEnvironmentModelCatalogs: async () => [],
      validateCustomProviderSelection: async () => ({ ok: true, capabilities: { imageInput: "unsupported" } }),
      checkAiHubFallbackPolicy: () => ({ allowed: true, reason: "Fixture allows primary." }),
      checkAiHubZeroSpendForProvider: () => ({ allowed: true, reason: "Fixture allows primary." }),
      hasContextValue: (value: unknown) => Array.isArray(value) ? value.length > 0 : typeof value === "string" ? value.trim().length > 0 : value && typeof value === "object" ? Object.keys(value).length > 0 : Boolean(value),
      // This fixture isolates helper/primary accounting; provider tool dispatch is covered by agent-specific tests.
      validateCustomAgentProviderSelection: async () => ({ ok: false, error: "Agent tool capability is not part of this accounting fixture." }),
      createChatTurnPreflight: () => async () => null,
      modulesConnectedNow: async () => ["custom:fixture:primary", "openai", "gemini"].map(id => ({ id, label: id, connected: true })),
      planModelConsult, collectConsultHelp, orchestratorInstruction,
      sanitizeAttachments: () => [], parseModeInstruction, parseModelTierField: () => ({ ok: true }), resolveRequestedRoute: () => ({ ok: true, route: null }),
      parseCustomProviderChoice: () => ({ ok: true, model: "primary" }), isHistory: () => true, isNote: () => true,
      checkTurnSize: () => ({ ok: true }), envCheck: () => ({ ok: true }),
      derivePriorPersonaLabels, recordRouterClassification: async () => ({ logged: false }),
      assembleTurn: (body: { consultHelp: string; text: string }) => ({ ok: true, messages: [
        { role: "system", content: body.consultHelp },
        { role: "user", content: body.text },
      ], usedIds: [] }),
      toAdapterMessages: (messages: unknown[]) => ({ ok: true, messages }),
      askConnectedModule: async (_owner: string, id: string, _text: string, mark: () => void) => {
        calls.push(id); mark();
        return { ok: true, text: `fixture help ${id}`, model: `fixture-${id}`, requestId: `request-${id}`, usage: id === "openai" ? { prompt_tokens: 3, completion_tokens: 5 } : unknownHelper ? null : { prompt_tokens: 7, completion_tokens: 9 } };
      },
      executeCustomChat: async (_owner: string, _chosen: unknown, messages: { content: string }[], _signal: AbortSignal, options: { onDispatch: () => void }) => {
        assert.match(messages[0].content, /fixture help openai/); assert.match(messages[0].content, /fixture help gemini/);
        calls.push("primary"); options.onDispatch();
        return { ok: true, text: "fixture final", provider: "custom:fixture:primary", model: "fixture-primary", requestId: "request-primary", usage: { prompt_tokens: 11, completion_tokens: 13 } };
      },
    });
    const body = { text: "Fixture question", memory: "off", provider: initial.provider, orchestrator: initial.provider, composerMode: "orchestrator", modelTier: "Fast", consult: { helperIds: ["openai", "gemini"], allowPaidHelpers: true } };
    const response = await exported.dispatch!(new Request("https://fixture.example/api/mind/turn", { method: "POST" }), "fixture-owner", body, () => {}, initial, record);
    assert.equal(response.status, 200);
    const streamText = await trackUsageResponse(response, { ...initial, dispatched: true }, record).text();
    assert.deepEqual(calls, ["openai", "gemini", "primary"], streamText);
    assert.equal(rows.size, 3);
    const entries = [...rows.values()].map(row => ({ ...row, kind: row.promptTokens == null || row.completionTokens == null ? "unknown" as const : "actual" as const }));
    assert.deepEqual(usageTotals(entries), { operations: 3, incomplete: unknownHelper ? 1 : 0, knownPromptTokens: unknownHelper ? 14 : 21, knownCompletionTokens: unknownHelper ? 18 : 27 });
    assert.deepEqual(new Set(entries.map(row => row.provider)), new Set(["openai", "gemini", "custom:fixture:primary"]));
    assert.ok(entries.every(row => row.operationId === operationId && row.outcome === "completed"));
  }
});
