import assert from "node:assert/strict";
import test from "node:test";
import { OfficialProviderApiAdapter, PROVIDER_API_PRESETS } from "./provider-brain-adapters.ts";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
const credentials = { getCredential: async (id: string) => id === "ollama" ? null : "test-key-not-a-real-secret" };

test("official API adapter probes the model catalogue and dispatches through the OpenAI-compatible protocol", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const adapter = new OfficialProviderApiAdapter({
    preset: PROVIDER_API_PRESETS.openai, credentials,
    fetcher: async (url, init = {}) => { calls.push({ url: String(url), init }); return String(url).endsWith("/models") ? response({ data: [{ id: "gpt-fixture" }] }) : response({ id: "req-1", choices: [{ message: { content: "fixture answer" } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }); },
    model: "gpt-fixture", rate: { inputPerMillion: 1, outputPerMillion: 2 },
  });
  const probe = await adapter.probe();
  assert.equal(probe.contractValid, true);
  assert.deepEqual(probe.capabilities.models, ["gpt-fixture"]);
  const result = await adapter.dispatch({ ownerId: "owner", id: "task", providerId: "openai", taskType: "read", prompt: "hello", riskTier: "low", sessionId: "s", policyVersion: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.dispatched, true);
  assert.equal(result.cost, 0.00014);
  assert.equal(calls.length, 2);
  assert.equal(new Headers(calls[1].init.headers).get("authorization"), "Bearer test-key-not-a-real-secret");
});

test("Gemini and Anthropic use provider-specific auth headers and request shapes", async () => {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  for (const id of ["gemini", "anthropic"] as const) {
    const adapter = new OfficialProviderApiAdapter({ preset: PROVIDER_API_PRESETS[id], credentials, fetcher: async (url, init = {}) => {
      seen.push({ url: String(url), init });
      return String(url).includes("models") ? response({ data: [{ name: "models.fixture-model", id: "fixture-model" }] }) : response({ usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: "text", text: "ok" }] });
    } });
    assert.equal((await adapter.probe()).contractValid, true);
    const result = await adapter.dispatch({ ownerId: "owner", id, providerId: id, taskType: "read", prompt: "hello", riskTier: "low", sessionId: "s", policyVersion: 1 });
    assert.equal(result.ok, true);
  }
  assert.equal(new Headers(seen.find(x => x.url.includes("generativelanguage"))?.init.headers).get("x-goog-api-key"), "test-key-not-a-real-secret");
  assert.equal(new Headers(seen.find(x => x.url.includes("anthropic"))?.init.headers).get("x-api-key"), "test-key-not-a-real-secret");
});

test("missing credentials block before dispatch and 429 is classified as cap-hit", async () => {
  let calls = 0;
  const missing = new OfficialProviderApiAdapter({ preset: PROVIDER_API_PRESETS.openai, credentials: { getCredential: async () => null }, fetcher: async () => { calls++; return response({}); } });
  assert.equal((await missing.probe()).failureType, "auth-expired");
  assert.equal((await missing.dispatch({ ownerId: "o", id: "t", providerId: "openai", taskType: "read", prompt: "x", riskTier: "low", sessionId: "s", policyVersion: 1 })).dispatched, false);
  assert.equal(calls, 0);
  const limited = new OfficialProviderApiAdapter({ preset: PROVIDER_API_PRESETS.groq, credentials, fetcher: async () => response({ error: "rate" }, 429) });
  const result = await limited.dispatch({ ownerId: "o", id: "t", providerId: "groq", taskType: "read", prompt: "x", riskTier: "low", sessionId: "s", policyVersion: 1 });
  assert.equal(result.failureType, "cap-hit");
});

test("a task canceled before dispatch never reaches the provider", async () => {
  const caller = new AbortController();
  caller.abort(new Error("canceled before dispatch"));
  let calls = 0;
  const adapter = new OfficialProviderApiAdapter({
    preset: PROVIDER_API_PRESETS.openai,
    credentials,
    fetcher: async () => { calls++; return response({}); },
  });
  const result = await adapter.dispatch({ ownerId: "owner", id: "pre-canceled", providerId: "openai", taskType: "read", prompt: "hello", riskTier: "low", sessionId: "s", policyVersion: 1, signal: caller.signal });
  assert.equal(result.ok, false);
  assert.equal(result.dispatched, false);
  assert.equal(result.failureType, "unknown");
  assert.deepEqual(result.rawResponse, { canceled: true });
  assert.equal(calls, 0);
});

test("caller cancellation during a provider body read is unknown, not a provider outage", async () => {
  const caller = new AbortController();
  const adapter = new OfficialProviderApiAdapter({
    preset: PROVIDER_API_PRESETS.openai,
    credentials,
    fetcher: async (_url, init = {}) => {
      const signal = init.signal as AbortSignal;
      return {
        ok: true,
        status: 200,
        text: () => new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new TypeError("The response stream was aborted.")), { once: true });
          setImmediate(() => caller.abort(new Error("caller canceled")));
        }),
      } as unknown as Response;
    },
  });
  const result = await adapter.dispatch({ ownerId: "owner", id: "cancel", providerId: "openai", taskType: "read", prompt: "hello", riskTier: "low", sessionId: "s", policyVersion: 1, signal: caller.signal });
  assert.equal(result.ok, false);
  assert.equal(result.dispatched, true);
  assert.equal(result.failureType, "unknown");
  assert.deepEqual(result.rawResponse, { error: "Provider API request canceled by caller" });
});

test("the adapter's own body-read deadline remains an outage with normalized abort errors", async () => {
  const adapter = new OfficialProviderApiAdapter({
    preset: PROVIDER_API_PRESETS.openai,
    credentials,
    timeoutMs: 1_000,
    fetcher: async (_url, init = {}) => {
      const signal = init.signal as AbortSignal;
      return {
        ok: true,
        status: 200,
        text: () => new Promise((_resolve, reject) => {
          if (signal.aborted) reject(new TypeError("The response stream was aborted."));
          else signal.addEventListener("abort", () => reject(new TypeError("The response stream was aborted.")), { once: true });
        }),
      } as unknown as Response;
    },
  });
  const result = await adapter.dispatch({ ownerId: "owner", id: "timeout", providerId: "openai", taskType: "read", prompt: "hello", riskTier: "low", sessionId: "s", policyVersion: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.dispatched, true);
  assert.equal(result.failureType, "outage");
  assert.deepEqual(result.rawResponse, { error: "Provider API request timed out" });
});

test("provider API response streaming stops and cancels as soon as the byte limit is exceeded", async () => {
  let canceled = false;
  let chunks = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunks++;
      controller.enqueue(new Uint8Array(chunks === 1 ? 1024 : 1));
      if (chunks === 2) controller.enqueue(new Uint8Array(100_000));
    },
    cancel() { canceled = true; },
  });
  const adapter = new OfficialProviderApiAdapter({
    preset: PROVIDER_API_PRESETS.openai,
    credentials,
    maxResponseBytes: 1024,
    fetcher: async () => new Response(stream, { status: 200 }),
  });
  const result = await adapter.dispatch({ ownerId: "owner", id: "oversized", providerId: "openai", taskType: "read", prompt: "hello", riskTier: "low", sessionId: "s", policyVersion: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.dispatched, true);
  assert.equal(result.failureType, "outage");
  assert.equal(result.rawResponse && (result.rawResponse as { error?: string }).error, "Provider response exceeded the configured size limit");
  assert.equal(chunks, 2, "the stream must stop reading on the first chunk that exceeds the limit");
  assert.equal(canceled, true);
});

test("adapter rejects non-TLS remote endpoints and never puts credentials in URLs", async () => {
  assert.throws(() => new OfficialProviderApiAdapter({ preset: { ...PROVIDER_API_PRESETS.openai, baseUrl: "http://example.com" }, credentials }));
  const adapter = new OfficialProviderApiAdapter({ preset: PROVIDER_API_PRESETS.openai, credentials, fetcher: async url => { assert.equal(new URL(String(url)).search, ""); return response({ data: [{ id: "gpt" }] }); } });
  await adapter.probe();
});


test("Kimi is represented as an official API adapter and Claude Code keeps auth inside its CLI", async () => {
  assert.equal(PROVIDER_API_PRESETS.kimi.protocol, "openai-compatible");
  const calls: string[][] = [];
  const adapter = new (await import("./provider-brain-adapters.ts")).ClaudeCodeCliAdapter({
    runner: {
      run: async args => { calls.push(args); return args[0] === "--version" ? { exitCode: 0, stdout: "2.0.0" } : { exitCode: 0, stdout: JSON.stringify({ result: "done" }) }; },
      authenticationStatus: async () => "authenticated",
    },
  });
  assert.equal((await adapter.probe()).contractValid, true);
  const result = await adapter.dispatch({ ownerId: "owner", id: "claude-task", providerId: "claude-code", taskType: "code", prompt: "inspect repository", riskTier: "low", sessionId: "s", policyVersion: 1 });
  assert.equal(result.ok, true);
  assert.deepEqual(result.rawResponse, { result: "done" });
  assert.ok(calls.some(args => args.includes("-p")));
  assert.ok(calls.every(args => !args.some(arg => /token|cookie|authorization/i.test(arg))));
});

test("Claude Code caller cancellation is unknown and never classified as a CLI outage", async () => {
  const { ClaudeCodeCliAdapter } = await import("./provider-brain-adapters.ts");
  let calls = 0;
  const preCanceled = new AbortController();
  preCanceled.abort(new Error("caller canceled"));
  const adapter = new ClaudeCodeCliAdapter({
    runner: {
      run: async () => { calls++; throw new Error("must not run"); },
      authenticationStatus: async () => "authenticated",
    },
  });
  const beforeDispatch = await adapter.dispatch({ ownerId: "owner", id: "pre-canceled", providerId: "claude-code", taskType: "code", prompt: "inspect", riskTier: "low", sessionId: "s", policyVersion: 1, signal: preCanceled.signal });
  assert.equal(beforeDispatch.dispatched, false);
  assert.equal(beforeDispatch.failureType, "unknown");
  assert.equal(calls, 0);

  const caller = new AbortController();
  const abortedDuringRun = new ClaudeCodeCliAdapter({
    runner: {
      run: async () => { calls++; caller.abort(new Error("caller canceled")); throw new Error("CLI stopped by abort"); },
      authenticationStatus: async () => "authenticated",
    },
  });
  const afterDispatch = await abortedDuringRun.dispatch({ ownerId: "owner", id: "aborted", providerId: "claude-code", taskType: "code", prompt: "inspect", riskTier: "low", sessionId: "s", policyVersion: 1, signal: caller.signal });
  assert.equal(afterDispatch.dispatched, true);
  assert.equal(afterDispatch.failureType, "unknown");
  assert.deepEqual(afterDispatch.rawResponse, { canceled: true });
  assert.equal(calls, 1);
});

test("Claude Code CLI probes, health checks and dispatch all enforce bounded deadlines", async () => {
  const { ClaudeCodeCliAdapter } = await import("./provider-brain-adapters.ts");
  const never = <T>() => new Promise<T>(() => undefined);
  const runner = {
    run: async () => never<{ exitCode: number; stdout: string }>(),
    authenticationStatus: async () => never<"authenticated" | "unauthenticated" | "unknown">(),
  };
  const adapter = new ClaudeCodeCliAdapter({ runner, timeoutMs: 20 });
  const started = Date.now();
  const probe = await adapter.probe();
  assert.equal(probe.failureType, "outage");
  assert.equal(probe.contractValid, false);
  assert.ok(Date.now() - started < 500, "a hung local CLI must not block provider wake indefinitely");
  const health = await adapter.healthCheck();
  assert.equal(health.reachable, false);
  assert.equal(health.contractValid, false);
  const dispatch = await adapter.dispatch({ ownerId: "owner", id: "timeout", providerId: "claude-code", taskType: "code", prompt: "inspect", riskTier: "low", sessionId: "s", policyVersion: 1 });
  assert.equal(dispatch.ok, false);
  assert.equal(dispatch.dispatched, true);
  assert.equal(dispatch.failureType, "outage");
  assert.deepEqual(dispatch.rawResponse, { error: "Claude Code CLI operation timed out." });
});

test("Claude Code adapter blocks dispatch when its official CLI is not authenticated", async () => {
  const adapter = new (await import("./provider-brain-adapters.ts")).ClaudeCodeCliAdapter({
    runner: { run: async () => ({ exitCode: 0, stdout: "2.0.0" }), authenticationStatus: async () => "unauthenticated" },
  });
  const probe = await adapter.probe();
  assert.equal(probe.failureType, "auth-expired");
  assert.equal(probe.contractValid, false);
});


test("OpenAI-compatible adapters emit bounded function tool declarations and reject malformed tools before dispatch", async () => {
  const sent: Record<string, unknown>[] = [];
  let calls = 0;
  const adapter = new OfficialProviderApiAdapter({
    preset: PROVIDER_API_PRESETS.groq, credentials,
    fetcher: async (_url, init = {}) => {
      calls++;
      if (init.body) sent.push(JSON.parse(String(init.body)));
      return response({ choices: [{ message: { tool_calls: [{ id: "call-1", type: "function", function: { name: "lookup", arguments: JSON.stringify({ q: "x" }) } }] } }] });
    },
  });
  const task = { ownerId: "owner", id: "tools", providerId: "groq", taskType: "agent", prompt: "use lookup", riskTier: "low" as const, sessionId: "s", policyVersion: 1, metadata: { tools: [{ type: "function", function: { name: "lookup", description: "Search", parameters: { type: "object", properties: { q: { type: "string" } } } } }] } };
  const result = await adapter.dispatch(task);
  assert.equal(result.ok, true);
  assert.equal((sent[0]?.tool_choice), "auto");
  assert.equal((sent[0]?.tools as unknown[]).length, 1);
  const invalid = await adapter.dispatch({ ...task, metadata: { tools: [{ function: { name: "bad name" } }] } });
  assert.equal(invalid.dispatched, false);
  assert.equal(calls, 1);
});
