import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Sql } from "../db.ts";
import { discoverAiModels, executeCustomChat, executeCustomAgentRound, rotateAiProviderKey, validateCustomProviderSelection, validateCustomAgentProviderSelection, aiProviderSpeechCredential } from "./ai-provider-config.server.ts";

const id = "11111111-1111-4111-8111-111111111111";
function fixture(overrides: Record<string, unknown> = {}) {
  const row = { id, label: "Fixture", base_url: "https://api.openai.com/v1", key_ciphertext: "fake-ciphertext", default_model: "chosen", models: ["chosen"], status: "catalogued", last_error: "", ...overrides };
  const updates: { query: string; params: unknown[] }[] = [];
  const sql = { query: async <T>(query: string, params: unknown[] = []) => {
    if (query.startsWith("select")) return (params[0] === "owner" ? [row] : []) as T[];
    updates.push({ query, params });
    return [{ ...row, key_ciphertext: params[2], status: params[3] }] as T[];
  } } as unknown as Sql;
  return { row, sql, updates, decrypt: () => "synthetic-key" };
}

test("failed discovery is a failed catalogue stage, and disappearing models preserve selection", async () => {
  const f = fixture();
  const failed = await discoverAiModels("owner", id, { ...f, request: async () => ({ status: 401, text: "", requestId: null }) });
  assert.equal(failed.ok, false); assert.equal(failed.stage, "catalogue"); assert.equal(failed.provider?.status, "credentials_rejected");
  const refreshed = await discoverAiModels("owner", id, { ...f, request: async () => ({ status: 200, text: JSON.stringify({ data: [{ id: "replacement" }] }), requestId: null }) });
  assert.equal(refreshed.provider?.defaultModel, "chosen"); assert.equal(refreshed.provider?.selectedModelAvailable, false); assert.equal(refreshed.provider?.inferenceVerifiedAt, null);
});

test("preflight rejects deleted, wrong-account or unavailable models without requesting providers", async () => {
  const f = fixture(); let calls = 0;
  const deps = { ...f, request: async () => { calls++; return { status: 200, text: "", requestId: null }; } };
  assert.equal((await validateCustomProviderSelection("other", { id, model: "chosen" }, deps)).ok, false);
  assert.equal((await validateCustomProviderSelection("owner", { id, model: "removed" }, deps)).ok, false);
  assert.equal((await executeCustomChat("owner", { id, model: "removed" }, [{ role: "user", content: "hi" }], undefined, deps)).ok, false);
  assert.equal(calls, 0);
});

test("only a successful inference records inference proof and 429 records a bounded model cooldown", async () => {
  const f = fixture();
  const limited = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, { ...f, request: async () => ({ status: 429, text: "", requestId: null, retryAfter: "30" }) });
  assert.equal(limited.ok, false); assert.equal(f.updates.at(-1)?.params[2], "rate_limited"); assert.equal(f.updates.at(-1)?.params[5], "chosen");
  const success = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, { ...f, request: async () => ({ status: 200, text: JSON.stringify({ model: "actual", choices: [{ message: { content: "answer" } }] }), requestId: "fixture-request" }) });
  assert.equal(success.ok, true); assert.match(f.updates.at(-1)!.query, /inference_verified_at=now/); assert.equal(f.updates.at(-1)?.params[2], "actual");
});

test("credential rotation preserves connection id and clears previous inference evidence", async t => {
  const prior = process.env.CONNECTOR_TOKEN_SECRET; process.env.CONNECTOR_TOKEN_SECRET = "synthetic-regression-secret";
  t.after(() => { if (prior === undefined) delete process.env.CONNECTOR_TOKEN_SECRET; else process.env.CONNECTOR_TOKEN_SECRET = prior; });
  const f = fixture();
  const rotated = await rotateAiProviderKey("owner", id, "synthetic-new-key", f);
  assert.equal(rotated.ok, true); if (rotated.ok) assert.equal(rotated.provider.id, id);
  assert.match(f.updates.at(-1)!.query, /inference_verified_at=null/);
  assert.notEqual(f.updates.at(-1)?.params[2], "synthetic-new-key");
});

test("speech credential selection permits only matching owner and implemented official audio hosts", async () => {
  assert.equal((await aiProviderSpeechCredential("other", id, fixture())).ok, false);
  assert.equal((await aiProviderSpeechCredential("owner", id, fixture({ base_url: "https://generativelanguage.googleapis.com/v1beta" }))).ok, false);
  const selected = await aiProviderSpeechCredential("owner", id, fixture());
  assert.equal(selected.ok, true); if (selected.ok) assert.equal(selected.provider, "openai");
});

test("unknown or text-only model images fail before dispatch; capable streams preserve real deltas", async () => {
  const image = { dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7x8AAAAASUVORK5CYII=" };
  const f = fixture(); let calls = 0;
  const unknown = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "image" }], undefined, { ...f, options: { images: [image] }, request: async () => { calls++; return { status: 200, text: "", requestId: null }; } });
  assert.equal(unknown.ok, false); assert.equal(calls, 0);
  const capable = fixture({ model_capabilities: { chosen: { imageInput: "supported", source: "catalogue", reasoningLevels: [] } } });
  const chunks: string[] = [];
  const result = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "image" }], undefined, { ...capable, options: { images: [image] }, onDelta: text => chunks.push(text), request: async (_row, _path, init, stream) => {
    assert.equal(JSON.parse(String(init.body)).stream, true);
    assert.equal(JSON.parse(String(init.body)).messages[0].content[1].image_url.url, image.dataUrl);
    stream!.onDelta("first "); stream!.onDelta("second");
    return { status: 200, text: "", requestId: "fixture", answer: { ok: true, text: "first second", model: "actual", usage: null } };
  } });
  assert.equal(result.ok, true); assert.deepEqual(chunks, ["first ", "second"]);
});

test("declared output caps reject an incompatible selected budget before helpers or inference", async () => {
  const f = fixture({ model_capabilities: { chosen: { imageInput: "unknown", source: "unknown", reasoningLevels: [], maxOutputTokens: 2048, contextWindowTokens: 8192, limitsSource: "catalogue" } } });
  let calls = 0;
  const deps = { ...f, options: { controls: { answerTokens: 4096 } }, request: async () => { calls++; return { status: 200, text: "", requestId: null }; } };
  assert.equal((await validateCustomProviderSelection("owner", { id, model: "chosen" }, deps)).ok, false);
  assert.equal((await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "Fixture" }], undefined, deps)).ok, false);
  const accepted = await validateCustomProviderSelection("owner", { id, model: "chosen" }, { ...deps, options: { controls: { answerTokens: 1024 } } });
  assert.equal(accepted.ok, true); if (accepted.ok) assert.equal(accepted.capabilities?.contextWindowTokens, 8192);
  assert.equal(calls, 0);
});

test("custom providers retain observed usage and exact router charges when no answer completes", async () => {
  const f = fixture({ base_url: "https://openrouter.ai/api/v1", default_model: "fixture/model:free", models: ["fixture/model:free"] });
  const selection = { id, model: "fixture/model:free" };
  for (const response of [
    { status: 200, requestId: "charged-empty", text: JSON.stringify({ id: "response-empty", model: "observed-model", choices: [], usage: { prompt_tokens: 20, completion_tokens: 0, cost: 0.00125 } }) },
    { status: 200, requestId: "charged-stream", text: "", answer: { ok: false as const, error: "Stream incomplete" }, observedModel: "observed-model", receipt: { usage: { prompt_tokens: 20, completion_tokens: 0 }, requestId: "charged-stream", responseId: "response-stream", actualCostMicros: 1250, currency: "USD" as const } },
    { status: 503, requestId: "charged-failure", text: JSON.stringify({ id: "response-failure", model: "observed-model", error: { message: "Failure after provider processing" }, usage: { prompt_tokens: 20, completion_tokens: 0, cost: 0.00125 } }) },
  ]) {
    const result = await executeCustomChat("owner", selection, [{ role: "user", content: "Fixture" }], undefined, { ...f, request: async () => response });
    assert.equal(result.ok, false); assert.equal(result.provider, "Fixture"); assert.equal(result.model, "observed-model");
    assert.deepEqual(result.usage, { prompt_tokens: 20, completion_tokens: 0 }); assert.equal(result.requestId, response.requestId);
    assert.equal(result.actualCostMicros, 1250); assert.equal(result.currency, "USD");
    assert.ok(!f.updates.some(update => update.query.includes("inference_verified_at=now")));
  }
});

test("custom failure bookkeeping outages preserve provider receipts and do not invent dollar costs", async () => {
  const f = fixture();
  const sql = { query: async <T>(query: string) => { if (query.startsWith("select")) return [f.row] as T[]; throw new Error("Synthetic bookkeeping outage"); } } as unknown as Sql;
  const result = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "Fixture" }], undefined, { ...f, sql,
    request: async () => ({ status: 503, requestId: "provider-request", text: JSON.stringify({ usage: { prompt_tokens: 9, cost: 0.1 } }) }) });
  assert.equal(result.ok, false); assert.equal(result.requestId, "provider-request"); assert.deepEqual(result.usage, { prompt_tokens: 9 });
  assert.equal(result.actualCostMicros, undefined); assert.equal(result.currency, undefined);
});

test("saved OpenRouter free models expose tools only when catalogued and enforce output limits", async () => {
  const model = "fixture/tool-model:free";
  const modelProfile = { id: model, inputModalities: ["text"], outputModalities: ["text"], contextTokens: 8192, promptPrice: 0, completionPrice: 0, supportsTools: true };
  const f = fixture({
    base_url: "https://openrouter.ai/api/v1",
    default_model: model,
    models: [model],
    model_profiles: { [model]: modelProfile },
    model_capabilities: { [model]: { imageInput: "unsupported", source: "catalogue", reasoningLevels: [], maxOutputTokens: 2048, contextWindowTokens: 8192, limitsSource: "catalogue" } },
  });
  const selection = { id, model };
  const valid = await validateCustomAgentProviderSelection("owner", selection, {
    ...f, freeOnly: true, options: { controls: { answerTokens: 1024 } },
  });
  assert.equal(valid.ok, true);
  if (valid.ok) assert.equal(valid.openRouterFree, true);

  const excessive = await validateCustomAgentProviderSelection("owner", selection, {
    ...f, options: { controls: { answerTokens: 4096 } },
  });
  assert.equal(excessive.ok, false);
  if (!excessive.ok) assert.match(excessive.error, /at most 2048 output tokens/);

  const unsupported = fixture({
    ...f.row,
    model_profiles: { [model]: { ...modelProfile, supportsTools: false } },
  });
  const denied = await validateCustomAgentProviderSelection("owner", selection, unsupported);
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.match(denied.error, /does not confirm function\/tool calling/);
});

test("saved OpenRouter agent rounds use the encrypted account connection, free routing and tool-call payload", async () => {
  const model = "fixture/tool-model:free";
  const f = fixture({
    base_url: "https://openrouter.ai/api/v1",
    default_model: model,
    models: [model],
    model_profiles: {
      [model]: { id: model, inputModalities: ["text"], outputModalities: ["text"], contextTokens: 8192, promptPrice: 0, completionPrice: 0, supportsTools: true },
    },
    model_capabilities: { [model]: { imageInput: "unsupported", source: "catalogue", reasoningLevels: [], maxOutputTokens: 2048, contextWindowTokens: 8192, limitsSource: "catalogue" } },
  });
  const selection = { id, model };
  let requestUrl = "";
  let payload: Record<string, unknown> = {};
  const tool = { type: "function" as const, function: { name: "mcp_docs_search", description: "Search read-only docs", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } };
  const result = await executeCustomAgentRound("owner", selection, [
    { role: "system", content: "I am Adrian's Mind OS." },
    { role: "user", content: "Find the release notes." },
  ], [tool], new AbortController().signal, {
    ...f,
    options: { controls: { answerTokens: 1024 } },
    request: async (_row, path, init, _stream, onDispatch) => {
      requestUrl = path;
      payload = JSON.parse(String(init?.body));
      onDispatch?.();
      return {
        status: 200, requestId: "fixture-openrouter-request",
        text: JSON.stringify({
          model,
          choices: [{ message: { content: "", tool_calls: [{
            id: "call-1", type: "function",
            function: { name: "mcp_docs_search", arguments: JSON.stringify({ query: "release notes" }) },
          }] } }],
          usage: { prompt_tokens: 45, completion_tokens: 12 },
        }),
      };
    },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(requestUrl, "chat/completions");
  assert.equal(payload.model, model);
  assert.equal(payload.max_tokens, 1024);
  assert.equal(payload.tool_choice, "auto");
  assert.deepEqual(payload.tools, [tool]);
  assert.deepEqual(payload.provider, { max_price: { prompt: 0, completion: 0, request: 0, image: 0 } });
  assert.equal(result.toolCalls[0]?.name, "mcp_docs_search");
  assert.deepEqual(result.toolCalls[0]?.arguments, { query: "release notes" });
  assert.equal(result.requestId, "fixture-openrouter-request");
  assert.equal(result.dispatched, true);
});


test("saved Groq model discovery and tool rounds use only the matching owner's encrypted BYOK connection", async () => {
  const model = "llama-fixture";
  const profile = { id: model, inputModalities: ["text"], outputModalities: ["text"], contextTokens: 8192, promptPrice: null, completionPrice: null, supportsTools: true };
  const f = fixture({
    label: "My Groq",
    base_url: "https://api.groq.com/openai/v1",
    default_model: model,
    models: [model],
    model_profiles: { [model]: profile },
    model_capabilities: { [model]: { imageInput: "unsupported", source: "catalogue", reasoningLevels: [], maxOutputTokens: 2048, contextWindowTokens: 8192, limitsSource: "catalogue", supportsTools: true } },
  });
  const selection = { id, model };
  const discovery = await discoverAiModels("owner", id, {
    ...f,
    request: async (row, path, init) => {
      assert.equal(row.base_url, "https://api.groq.com/openai/v1");
      assert.equal(path, "models");
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer synthetic-key");
      return {
        status: 200,
        requestId: "groq-models-request",
        text: JSON.stringify({ data: [{
          id: model,
          context_length: 8192,
          supported_parameters: ["tools"],
          pricing: { prompt: "0", completion: "0" },
          architecture: { input_modalities: ["text"], output_modalities: ["text"] },
        }] }),
      };
    },
  });
  assert.ok(discovery.ok);
  assert.deepEqual(discovery.provider.models, [model]);
  assert.equal(discovery.provider.modelProfiles?.[0]?.supportsTools, true);
  assert.equal(discovery.provider.inferenceVerifiedAt, null);

  const valid = await validateCustomAgentProviderSelection("owner", selection, { ...f, options: { controls: { answerTokens: 1024 } } });
  assert.ok(valid.ok);
  assert.equal(valid.providerId, "groq");
  assert.equal(valid.openRouterFree, false);

  const wrongOwner = await validateCustomAgentProviderSelection("other", selection, f);
  assert.equal(wrongOwner.ok, false);
  const freeOnly = await validateCustomAgentProviderSelection("owner", selection, { ...f, freeOnly: true });
  assert.equal(freeOnly.ok, false);

  const tool = { type: "function" as const, function: {
    name: "mcp_docs_search", description: "Search approved docs",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
  } };
  let dispatched = 0, observedBody: Record<string, unknown> = {}, observedPath = "";
  const result = await executeCustomAgentRound("owner", selection, [
    { role: "system", content: "I am Adrian's Mind OS." },
    { role: "user", content: "Find the release notes." },
  ], [tool], new AbortController().signal, {
    ...f,
    options: { controls: { answerTokens: 1024 } },
    request: async (row, path, init, _stream, onDispatch) => {
      assert.equal(row.base_url, "https://api.groq.com/openai/v1");
      observedPath = path;
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer synthetic-key");
      const rawBody = String(init?.body);
      assert.equal(rawBody.includes("synthetic-key"), false);
      observedBody = JSON.parse(rawBody);
      dispatched++;
      onDispatch?.();
      return {
        status: 200,
        requestId: "groq-owner-request-1",
        text: JSON.stringify({
          model: "llama-fixture-reported",
          choices: [{ message: { content: "", tool_calls: [{
            id: "groq-call-1", type: "function",
            function: { name: "mcp_docs_search", arguments: JSON.stringify({ query: "release notes" }) },
          }] } }],
          usage: { prompt_tokens: 37, completion_tokens: 9 },
        }),
      };
    },
  });
  assert.ok(result.ok);
  assert.equal(observedPath, "chat/completions");
  assert.equal(observedBody.model, model);
  assert.equal(observedBody.tool_choice, "auto");
  assert.deepEqual(observedBody.tools, [tool]);
  assert.equal(result.toolCalls[0]?.id, "groq-call-1");
  assert.equal(result.toolCalls[0]?.name, "mcp_docs_search");
  assert.deepEqual(result.toolCalls[0]?.arguments, { query: "release notes" });
  assert.equal(result.model, "llama-fixture-reported");
  assert.equal(result.requestId, "groq-owner-request-1");
  assert.deepEqual(result.usage, { prompt_tokens: 37, completion_tokens: 9 });
  assert.equal(result.dispatched, true);
  assert.equal(dispatched, 1);

  const unsupported = fixture({ ...f.row, model_profiles: { [model]: { ...profile, supportsTools: false } } });
  assert.equal((await executeCustomAgentRound("owner", selection, [], [tool], new AbortController().signal, unsupported)).ok, false);
});

test("custom chat circuit pauses repeated failed dispatches and recovers after cooldown", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let now = 1_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 2, cooldownMs: 5_000 });
  let calls = 0;
  const f = fixture();
  const failing = { ...f, circuits, now: () => now, request: async () => { calls++; return { status: 503, text: "", requestId: null }; } };
  await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, failing);
  await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, failing);
  assert.equal(calls, 2);
  const blocked = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, failing);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.dispatched, false);
  assert.equal(calls, 2, "open circuit never reaches the provider");
  assert.match(blocked.error, /paused after repeated upstream failures/);
  now += 5_000;
  const recovered = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, {
    ...f, circuits, now: () => now,
    request: async () => { calls++; return { status: 200, text: JSON.stringify({ model: "actual", choices: [{ message: { content: "answer" } }] }), requestId: "fixture" }; },
  });
  assert.equal(recovered.ok, true);
  assert.equal(calls, 3);
  assert.equal(circuits.snapshot("custom:" + id)?.state, "closed");
});

test("custom agent rounds share the custom:<id> breaker with chat", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let now = 1_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 2, cooldownMs: 5_000 });
  const model = "fixture/tool-model:free";
  const f = fixture({
    base_url: "https://openrouter.ai/api/v1",
    default_model: model,
    models: [model],
    model_profiles: { [model]: { id: model, inputModalities: ["text"], outputModalities: ["text"], contextTokens: 8192, promptPrice: 0, completionPrice: 0, supportsTools: true } },
    model_capabilities: { [model]: { imageInput: "unsupported", source: "catalogue", reasoningLevels: [], maxOutputTokens: 2048, contextWindowTokens: 8192, limitsSource: "catalogue" } },
  });
  const tool = { type: "function" as const, function: { name: "mcp_docs_search", description: "Search docs", parameters: { type: "object", properties: {}, required: [] } } };
  const selection = { id, model };
  let calls = 0;
  const failing = { ...f, circuits, now: () => now, request: async () => { calls++; return { status: 503, text: "", requestId: null, retryAfter: "120" }; } };
  await executeCustomAgentRound("owner", selection, [{ role: "user", content: "find" }], [tool], new AbortController().signal, failing);
  await executeCustomAgentRound("owner", selection, [{ role: "user", content: "find" }], [tool], new AbortController().signal, failing);
  assert.equal(calls, 2);
  const snap = circuits.snapshot("custom:" + id);
  assert.equal(snap?.state, "open");
  assert.equal(snap?.openUntil, new Date(now + 120_000).toISOString(), "the 503 Retry-After extends the shared pause");
  const blocked = await executeCustomAgentRound("owner", selection, [{ role: "user", content: "find" }], [tool], new AbortController().signal, failing);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.dispatched, false);
  assert.equal(calls, 2, "an open shared breaker never reaches the provider");
  assert.match(blocked.error, /paused after repeated upstream failures/);
  now += 120_000;
  const recovered = await executeCustomAgentRound("owner", selection, [{ role: "user", content: "find" }], [tool], new AbortController().signal, {
    ...f, circuits, now: () => now,
    request: async () => { calls++; return { status: 200, text: JSON.stringify({ model, choices: [{ message: { content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "mcp_docs_search", arguments: "{}" } }] } }] }), requestId: "fixture" }; },
  });
  assert.equal(recovered.ok, true);
  assert.equal(calls, 3);
  assert.equal(circuits.snapshot("custom:" + id)?.state, "closed");
});

test("a 422 refusal and an unreadable 2xx reply each resolve a half-open custom-provider trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let now = 4_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const f = fixture();
  const key = "custom:" + id;
  const make = (request: () => Promise<{ status: number; text: string; requestId: string | null; retryAfter?: string | null }>) =>
    ({ ...f, circuits, now: () => now, request: async () => ({ ...(await request()), requestId: "r" }) });
  const failed = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, make(async () => ({ status: 503, text: "", requestId: null })));
  assert.equal(failed.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  now += 6_000;
  const refused = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, make(async () => ({ status: 422, text: JSON.stringify({ error: { message: "bad request" } }), requestId: null })));
  assert.equal(refused.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 422 refusal is an answer, not an outage");
  await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, make(async () => ({ status: 503, text: "", requestId: null })));
  assert.equal(circuits.snapshot(key)?.state, "open");
  now += 6_000;
  const unreadable = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, make(async () => ({ status: 200, text: "not json", requestId: null })));
  assert.equal(unreadable.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 2xx unreadable body is not an outage");
});

test("a post-admission image guard and a provider-unreadable throw both resolve a half-open custom trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let now = 7_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "custom:" + id;
  const image = { dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7x8AAAAASUVORK5CYII=" };
  const f = fixture();
  const failing = { ...f, circuits, now: () => now, request: async () => ({ status: 503, text: "", requestId: null }) };
  const open = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, failing);
  assert.equal(open.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  now = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  // The image capability guard fires after admission without reaching the provider.
  const guarded = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "image" }], undefined, {
    ...f, circuits, now: () => now, options: { images: [image] },
    request: async () => { throw new Error("must not dispatch"); },
  });
  assert.equal(guarded.ok, false);
  assert.equal(guarded.dispatched, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a post-admission local guard releases the trial");
  // A marked answered throw (a broken 2xx body read) is a shape defect, not an outage.
  await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, failing);
  assert.equal(circuits.snapshot(key)?.state, "open");
  now = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const broken = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, {
    ...f, circuits, now: () => now,
    request: async () => { throw Object.assign(new TypeError("body stream broke"), { answered: true }); },
  });
  assert.equal(broken.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "an answered provider throw releases the trial");
});

test("an answered provider throw resolves a half-open custom agent-round trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const now = 8_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "custom:" + id;
  const model = "fixture/tool-model:free";
  const f = fixture({
    base_url: "https://openrouter.ai/api/v1",
    default_model: model,
    models: [model],
    model_profiles: { [model]: { id: model, inputModalities: ["text"], outputModalities: ["text"], contextTokens: 8192, promptPrice: 0, completionPrice: 0, supportsTools: true } },
    model_capabilities: { [model]: { imageInput: "unsupported", source: "catalogue", reasoningLevels: [], maxOutputTokens: 2048, contextWindowTokens: 8192, limitsSource: "catalogue" } },
  });
  const tool = { type: "function" as const, function: { name: "mcp_docs_search", description: "Search docs", parameters: { type: "object", properties: {}, required: [] } } };
  const selection = { id, model };
  const failing = { ...f, circuits, now: () => now, request: async () => { throw Object.assign(new TypeError("body stream broke"), { answered: true }); } };
  const failed = await executeCustomAgentRound("owner", selection, [{ role: "user", content: "find" }], [tool], new AbortController().signal, failing);
  assert.equal(failed.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "an answered throw never opens the breaker");
});

test("custom chat releases a half-open trial when the caller cancels its own request", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let now = 2_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const f = fixture();
  const outage = { ...f, circuits, now: () => now, request: async () => ({ status: 503, text: "", requestId: null }) };
  await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, outage);
  assert.equal(circuits.snapshot("custom:" + id)?.state, "open");
  now += 6_000;
  const controller = new AbortController();
  const stopped = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], controller.signal, {
    ...f, circuits, now: () => now,
    request: async () => { controller.abort(); throw Object.assign(new Error("aborted"), { name: "AbortError" }); },
  });
  assert.equal(stopped.ok, false);
  assert.equal(circuits.snapshot("custom:" + id)?.state, "closed", "a caller cancel is not an upstream outage");
});

test("a local request-build throw after admission releases the half-open custom trial without sending", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let now = 12_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "custom:" + id;
  const f = fixture();
  const failing = { ...f, circuits, now: () => now, request: async () => ({ status: 503, text: "", requestId: null }) };
  await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, failing);
  assert.equal(circuits.snapshot(key)?.state, "open");
  now += 6_000;
  let calls = 0;
  // An answerTokens budget outside the adapter's accepted range makes
  // buildProviderChatRequest throw after admission, before any transport.
  const built = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, {
    ...f, circuits, now: () => now, options: { controls: { answerTokens: 50 } },
    request: async () => { calls++; return { status: 200, text: "{}", requestId: null }; },
  });
  assert.equal(built.ok, false);
  assert.equal(calls, 0, "the provider was never contacted");
  assert.match(built.ok ? "" : built.error, /answer token budget/i);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local request-build throw is not an outage");
});

test("model discovery honours the owner discovery breaker and settles outages only", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let now = 5_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 2, cooldownMs: 5_000 });
  const key = "owner:owner:discovery:" + id;
  const f = fixture();
  let calls = 0;
  const failing = { ...f, circuits, circuitKey: key, now: () => now, request: async () => { calls++; return { status: 503, text: "", requestId: null }; } };

  for (let attempt = 0; attempt < 2; attempt++) await discoverAiModels("owner", id, failing);
  assert.equal(circuits.snapshot(key)?.state, "open");
  const paused = await discoverAiModels("owner", id, { ...failing, request: async () => { calls++; return { status: 200, text: "{}", requestId: null }; } });
  assert.equal(paused.ok, false);
  assert.match(paused.ok ? "" : paused.error, /paused after repeated upstream failures/);
  assert.equal(calls, 2, "an open discovery breaker sends no request");

  now += 6_000;
  const recovered = await discoverAiModels("owner", id, { ...f, circuits, circuitKey: key, now: () => now, request: async () => ({ status: 200, text: JSON.stringify({ data: [{ id: "chosen" }] }), requestId: null }) });
  assert.ok(recovered.ok);
  assert.equal(circuits.snapshot(key)?.state, "closed");

  // A credential refusal is the provider answering: it must not open the breaker.
  const other = 8_000_000;
  const refusalCircuits = new CircuitRegistry({ now: () => other, failureThreshold: 1, cooldownMs: 5_000 });
  const refused = await discoverAiModels("owner", id, { ...f, circuits: refusalCircuits, circuitKey: key, now: () => other, request: async () => ({ status: 401, text: "", requestId: null }) });
  assert.equal(refused.ok, false);
  assert.equal(refusalCircuits.snapshot(key)?.state, "closed", "a 401 refusal closes a half-open trial rather than opening the circuit");

  // A transport throw (no HTTP status) is an outage.
  const transport = 9_000_000;
  const transportCircuits = new CircuitRegistry({ now: () => transport, failureThreshold: 1, cooldownMs: 5_000 });
  const unreachable = await discoverAiModels("owner", id, { ...f, circuits: transportCircuits, circuitKey: key, now: () => transport, request: async () => { throw new Error("socket hang up"); } });
  assert.equal(unreachable.ok, false);
  assert.equal(transportCircuits.snapshot(key)?.state, "open", "a transport throw opens the discovery breaker");
});

test("a local dispatch callback throw releases the custom-provider breaker lease instead of recording an outage", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let now = 9_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "custom:" + id;
  const f = fixture();
  const open = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, {
    ...f, circuits, now: () => now, request: async () => ({ status: 503, text: "", requestId: null }),
  });
  assert.equal(open.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  now = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  // The half-open trial is admitted; the callback throws before the pinned fetch.
  const reached = { count: 0 };
  const throwing = (base: typeof f) => ({
    ...base, circuits, now: () => now,
    onDispatch: () => { throw new Error("usage journal unavailable"); },
    request: async (_row: unknown, _path: string, _init: unknown, _stream: unknown, onDispatch?: () => void) => {
      reached.count++; onDispatch?.();
      return { status: 200, text: JSON.stringify({ model: "actual", choices: [{ message: { content: "answer" } }] }), requestId: "fixture" };
    },
  });
  const chat = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, throwing(f));
  assert.equal(chat.ok, false);
  assert.equal(chat.dispatched, false, "the local callback failure happens before the request is sent");
  assert.match(chat.error, /could not be recorded locally/);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local dispatch callback throw is not a provider outage");
  // The agent round shares the same breaker and must behave identically.
  const model = "fixture/tool-model:free";
  const agent = fixture({
    base_url: "https://openrouter.ai/api/v1", default_model: model, models: [model],
    model_profiles: { [model]: { id: model, inputModalities: ["text"], outputModalities: ["text"], contextTokens: 8192, promptPrice: 0, completionPrice: 0, supportsTools: true } },
    model_capabilities: { [model]: { imageInput: "unsupported", source: "catalogue", reasoningLevels: [], maxOutputTokens: 2048, contextWindowTokens: 8192, limitsSource: "catalogue" } },
  });
  const tool = { type: "function" as const, function: { name: "mcp_docs_search", description: "Search docs", parameters: { type: "object", properties: {}, required: [] } } };
  const primed = await executeCustomAgentRound("owner", { id, model }, [{ role: "user", content: "find" }], [tool], new AbortController().signal, {
    ...agent, circuits, now: () => now, request: async () => ({ status: 503, text: "", requestId: null }),
  });
  assert.equal(primed.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  now = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const round = await executeCustomAgentRound("owner", { id, model }, [{ role: "user", content: "find" }], [tool], new AbortController().signal, throwing(agent));
  assert.equal(round.ok, false);
  assert.equal(round.dispatched, false);
  assert.match(round.error, /could not be recorded locally/);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local agent dispatch callback throw is not a provider outage");
  assert.equal(reached.count, 2, "only the admitted chat and agent trials reached the transport seam");
});

test("a local provider endpoint guard releases the custom and discovery trials without an outage", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let now = 13_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "custom:" + id;
  const localOnly = fixture({ base_url: "https://localhost/v1" });
  const f = fixture();
  await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, {
    ...f, circuits, now: () => now, request: async () => ({ status: 503, text: "", requestId: null }),
  });
  assert.equal(circuits.snapshot(key)?.state, "open");
  now += 6_000;
  // The real transport refuses the saved endpoint before any network attempt.
  const chat = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, {
    ...localOnly, circuits, now: () => now,
  });
  assert.equal(chat.ok, false);
  assert.equal(chat.dispatched, false, "nothing was sent to the refused endpoint");
  assert.match(chat.ok ? "" : chat.error, /endpoint is not valid/i);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local endpoint guard never opens the breaker");

  // The agent round shares the breaker and must release its trial the same way.
  const model = "fixture/tool-model:free";
  const agentFixture = (base_url: string) => fixture({
    base_url, default_model: model, models: [model],
    model_profiles: { [model]: { id: model, inputModalities: ["text"], outputModalities: ["text"], contextTokens: 8192, promptPrice: 0, completionPrice: 0, supportsTools: true } },
    model_capabilities: { [model]: { imageInput: "unsupported", source: "catalogue", reasoningLevels: [], maxOutputTokens: 2048, contextWindowTokens: 8192, limitsSource: "catalogue" } },
  });
  const tool = { type: "function" as const, function: { name: "mcp_docs_search", description: "Search docs", parameters: { type: "object", properties: {}, required: [] } } };
  const selection = { id, model };
  const agent = agentFixture("https://openrouter.ai/api/v1");
  await executeCustomAgentRound("owner", selection, [{ role: "user", content: "find" }], [tool], new AbortController().signal, {
    ...agent, circuits, now: () => now, request: async () => ({ status: 503, text: "", requestId: null }),
  });
  assert.equal(circuits.snapshot(key)?.state, "open");
  now += 6_000;
  const round = await executeCustomAgentRound("owner", selection, [{ role: "user", content: "find" }], [tool], new AbortController().signal, {
    ...agentFixture("https://localhost/v1"), circuits, now: () => now,
  });
  assert.equal(round.ok, false);
  assert.equal(round.dispatched, false);
  assert.match(round.ok ? "" : round.error, /endpoint is not valid/i);
  assert.equal(circuits.snapshot(key)?.state, "closed", "the agent local guard releases the shared trial");

  // Discovery uses the owner discovery breaker and releases its trial too.
  const discoveryKey = "owner:owner:discovery:" + id;
  const discovery = fixture({ base_url: "https://localhost/v1" });
  const discoveryCircuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  await discoverAiModels("owner", id, {
    ...f, circuits: discoveryCircuits, circuitKey: discoveryKey, now: () => now, request: async () => ({ status: 503, text: "", requestId: null }),
  });
  assert.equal(discoveryCircuits.snapshot(discoveryKey)?.state, "open");
  now += 6_000;
  const refreshed = await discoverAiModels("owner", id, { ...discovery, circuits: discoveryCircuits, circuitKey: discoveryKey, now: () => now });
  assert.equal(refreshed.ok, false);
  assert.equal(discoveryCircuits.snapshot(discoveryKey)?.state, "closed", "discovery releases the trial for a local endpoint guard");
});

test("provider 2xx body-read timeouts remain transport failures for the custom breaker", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const source = readFileSync(new URL("./ai-provider-config.server.ts", import.meta.url), "utf8");
  assert.match(source, /catch \(caught\) \{\s*\/\/ A body read aborted[\s\S]*?if \(caught instanceof Error && caught.name === "TimeoutError"\) throw caught;/,
    "requestProvider must not relabel its own body-read deadline as an answered 2xx shape defect");

  let now = 20_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "custom:" + id;
  circuits.failure(key, { status: 503 });
  now += 6_000;
  const timedOut = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, {
    ...fixture(), circuits, now: () => now,
    request: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
  });
  assert.equal(timedOut.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open", "the failed half-open body-read attempt must reopen the breaker");
});

test("a custom provider stream TimeoutError reopens its half-open breaker", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let now = 23_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "custom:" + id;
  circuits.failure(key, { status: 503 });
  now += 6_000;
  const result = await executeCustomChat("owner", { id, model: "chosen" }, [{ role: "user", content: "hi" }], undefined, {
    ...fixture(), circuits, now: () => now, onDelta: () => undefined,
    request: (async () => ({ status: 200, text: "", requestId: null, answer: { ok: false, error: "The provider stream timed out before completion.", timedOut: true } })) as never,
  });
  assert.equal(result.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open", "a timed-out 2xx stream must record a failure");
});
