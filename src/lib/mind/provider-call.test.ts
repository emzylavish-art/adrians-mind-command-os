import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { callConfiguredProvider, configuredProviders, selectProvider, parseProviderText, routeSelectedModel } from "./provider-call.ts";
import { CircuitRegistry } from "./integration-resilience.ts";

describe("provider calls", () => {
  it("refuses a missing key without contacting a provider", async () => {
    let called = false;
    const selected = selectProvider("openai", {});
    assert.equal(selected.ok, false);
    const result = await callConfiguredProvider({
      id: "openai", key: "", prompt: "hello",
      fetch: async () => { called = true; return { ok: true, status: 200, text: async () => "nope" }; },
    });
    assert.equal(called, false);
    assert.match(result.error, /Nothing was sent/);
    assert.equal(configuredProviders({}).openai, false);
    assert.equal(selectProvider("grok", {}).ok, true);
    assert.deepEqual(selectProvider("openrouter", { OPENROUTER_API_KEY: "fixture" }), { ok: true, id: "openrouter", model: "nvidia/nemotron-3.5-lightning:free" });
    assert.equal(selectProvider("openrouter", {}).ok, false);
  });
  it("delivers the full prompt and history and keeps a long vendor reply", async () => {
    const prompt = "p".repeat(6000) + "!";
    const history = "h".repeat(7000) + "?";
    const reply = "r".repeat(6200) + ".";
    for (const id of ["gemini", "openrouter"] as const) {
      const result = await callConfiguredProvider({
        id, model: id === "openrouter" ? "vendor/example:free" : undefined, key: "fixture", prompt, history: [{ role: "user", content: history }],
        fetch: async (_url, init) => {
          const body = JSON.parse(String(init?.body));
          assert.deepEqual(id === "gemini" ? body.contents.map((row: { parts: { text: string }[] }) => row.parts[0].text) :
            body.messages.map((row: { content: string }) => row.content), [history, prompt]);
          const payload = id === "gemini" ? { candidates: [{ content: { parts: [{ text: reply }] } }] } : { choices: [{ message: { content: reply } }] };
          return Response.json(payload);
        },
      });
      assert.equal(result.text, reply);
    }
  });

  it("caps buffered provider JSON replies while streaming and rejects oversized output", async () => {
    let reads = 0;
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads++;
        controller.enqueue(new Uint8Array(reads === 1 ? 500_000 : 1));
        if (reads === 2) controller.enqueue(new Uint8Array(40_000));
      },
      cancel() { canceled = true; },
    });
    const result = await callConfiguredProvider({
      id: "openai", key: "fixture", prompt: "read this",
      fetch: async () => new Response(stream, { status: 200 }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.dispatched, true);
    assert.match(result.error, /larger than the supported limit/i);
    assert.equal(reads, 2);
    assert.equal(canceled, true);
  });

  it("forwards cancellation to the actual pending vendor fetch", async () => {
    const controller = new AbortController();
    let sawAbort = false;
    const result = callConfiguredProvider({
      id: "gemini", key: "fixture", prompt: "wait", signal: controller.signal,
      fetch: (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => { sawAbort = true; reject(new Error("stopped")); });
      }),
    });
    controller.abort();
    assert.equal((await result).ok, false);
    assert.ok(sawAbort);
  });

  it("reports a rate limit without substituting", async () => {
    const result = await callConfiguredProvider({
      id: "anthropic", key: "test-key", prompt: "hello",
      fetch: async (url, init) => {
        assert.match(url, /anthropic/);
        assert.equal((init?.headers as Record<string, string>)["x-api-key"], "test-key");
        return { ok: false, status: 429, headers: new Headers({ "retry-after": "12" }), text: async () => "" };
      },
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /rate limited/);
    assert.equal(result.httpStatus, 429);
    assert.equal(result.retryAfter, "12");
    assert.equal(result.text, "");
  });
  it("maps personality system instructions to each provider's native field", async () => {
    const inputs = [
      ["openai", "messages"],
      ["openrouter", "messages"],
      ["anthropic", "system"],
      ["gemini", "systemInstruction"],
    ] as const;
    for (const [id, field] of inputs) {
      const requests: Record<string, unknown>[] = [];
      const result = await callConfiguredProvider({
        id, model: id === "openrouter" ? "vendor/example:free" : undefined, key: "test-key", prompt: "hello", systemPrompt: "Style preference only.",
        fetch: async (_url, init) => {
          requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return { ok: true, status: 200, text: async () => id === "gemini"
            ? JSON.stringify({ candidates: [{ content: { parts: [{ text: "reply" }] } }] })
            : id === "anthropic"
              ? JSON.stringify({ content: [{ type: "text", text: "reply" }] })
              : JSON.stringify({ choices: [{ message: { content: "reply" } }] }) };
        },
      });
      assert.equal(result.ok, true);
      const request = requests[0];
      assert.ok(request);
      if (field === "messages") {
        assert.deepEqual((request.messages as unknown[])[0], { role: "system", content: "Style preference only." });
      } else if (field === "system") {
        assert.equal(request.system, "Style preference only.");
        assert.deepEqual(request.messages, [{ role: "user", content: "hello" }]);
      } else {
        assert.deepEqual(request.systemInstruction, { parts: [{ text: "Style preference only." }] });
        assert.deepEqual(request.contents, [{ role: "user", parts: [{ text: "hello" }] }]);
      }
    }
  });
  it("extracts assistant text from each provider response", () => {
    assert.equal(parseProviderText("openai", JSON.stringify({ choices: [{ message: { content: "hello" } }] })), "hello");
    assert.equal(parseProviderText("openrouter", JSON.stringify({ choices: [{ message: { content: [{ type: "text", text: "one" }] } }] })), "one");
    assert.equal(parseProviderText("anthropic", JSON.stringify({ content: [{ type: "text", text: "two" }] })), "two");
    assert.equal(parseProviderText("gemini", JSON.stringify({ candidates: [{ content: { parts: [{ text: "three" }] } }] })), "three");
    assert.equal(parseProviderText("gemini", JSON.stringify({ candidates: [{ content: { parts: [{ text: "Private reasoning", thought: true }, { text: "Public answer" }] } }] })), "Public answer");
    assert.equal(parseProviderText("openai", "not json"), "");
    assert.equal(parseProviderText("anthropic", JSON.stringify({ content: [{ type: "tool_use", input: { token: "secret" } }] })), "");
  });
  it("preserves recent conversation messages but not provider JSON", async () => {
    const result = await callConfiguredProvider({
      id: "openai", key: "key", prompt: "second", history: [{ role: "user", content: "first" }],
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        assert.deepEqual(body.messages, [{ role: "user", content: "first" }, { role: "user", content: "second" }]);
        return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "reply" } }] }) };
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, "reply");
  });

});


it("blocks OpenRouter automatic and paid models and sends the exact free model with a zero-price cap", async () => {
  let calls = 0;
  const send = (model: string) => callConfiguredProvider({
    id: "openrouter", model, key: "fixture", prompt: "Synthetic check",
    fetch: async (url, init) => {
      calls++;
      assert.match(url, /^https:\/\/openrouter\.ai\//);
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, "vendor/example:free");
      assert.deepEqual(body.provider.max_price, { prompt: 0, completion: 0, request: 0, image: 0 });
      return { ok: true, status: 200, text: async () => JSON.stringify({ model: body.model, choices: [{ message: { content: "Fixture response" } }] }) };
    },
  });
  for (const model of ["openrouter/auto", "openrouter/free", "vendor/example", ""]) {
    assert.equal((await send(model)).httpStatus, 400);
  }
  assert.equal(calls, 0);
  assert.equal((await send("vendor/example:free")).model, "vendor/example:free");
  assert.equal(calls, 1);
});

it("selects the supported Gemini default and sends credentials only in headers", async () => {
  const model = "gemini-3.1-flash-lite";
  assert.deepEqual(selectProvider("gemini", { GEMINI_API_KEY: "fixture" }), { ok: true, id: "gemini", model });
  const result = await callConfiguredProvider({
    id: "gemini", key: "fixture-secret", prompt: "Synthetic check",
    fetch: async (url, init) => {
      assert.match(url, new RegExp(model + ":generateContent$"));
      assert.equal(url.includes("fixture-secret"), false);
      assert.equal(new Headers(init?.headers).get("x-goog-api-key"), "fixture-secret");
      return { ok: true, status: 200, text: async () => JSON.stringify({ modelVersion: model, candidates: [{ content: { parts: [{ text: "Fixture response" }] } }] }) };
    },
  });
  assert.equal(result.model, model);
});

describe("provider call circuits and retry guidance", () => {
  const jsonReply = () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "ok" } }] }) });
  const rateLimited = () => ({ ok: false, status: 429, headers: new Headers({ "retry-after": "2" }), text: async () => "" });

  it("blocks an open circuit without contacting the provider, then admits one trial after cooldown", async () => {
    let now = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
    let calls = 0;
    const input = {
      id: "openai" as const, key: "fixture", prompt: "hello", circuits, now: () => now,
      fetch: async () => { calls += 1; return rateLimited(); },
    };
    const first = await callConfiguredProvider(input);
    assert.equal(first.httpStatus, 429);
    assert.equal(calls, 1);
    const blocked = await callConfiguredProvider(input);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.dispatched, false);
    assert.equal(blocked.circuitOpen, true);
    assert.equal(calls, 1, "open circuit must not send another request");
    assert.match(blocked.error, /paused after repeated upstream failures/);
    now += 5_000;
    const trial = await callConfiguredProvider({
      ...input,
      fetch: async () => { calls += 1; return jsonReply(); },
    });
    assert.equal(trial.ok, true);
    assert.equal(calls, 2);
    assert.equal(circuits.snapshot("openai")?.state, "closed");
  });

  it("non-retryable 4xx responses do not trip the circuit", async () => {
    const circuits = new CircuitRegistry({ failureThreshold: 1 });
    for (let index = 0; index < 3; index++) {
      const result = await callConfiguredProvider({
        id: "anthropic", key: "fixture", prompt: "hello", circuits,
        fetch: async () => ({ ok: false, status: 400, text: async () => "" }),
      });
      assert.equal(result.ok, false);
      assert.equal(result.circuitOpen, undefined);
      assert.equal(result.httpStatus, 400);
    }
    assert.equal(circuits.snapshot("anthropic")?.state, "closed");
  });

  it("reports a bounded retry-after delay in milliseconds, using jittered backoff when the header is unusable", async () => {
    const withHeader = await callConfiguredProvider({
      id: "anthropic", key: "fixture", prompt: "hello",
      fetch: async () => rateLimited(),
    });
    assert.equal(withHeader.retryAfter, "2");
    assert.equal(withHeader.retryAfterMs, 2_000);
    const withoutHeader = await callConfiguredProvider({
      id: "anthropic", key: "fixture", prompt: "hello",
      backoffBaseMs: 400, backoffMaxMs: 1_600, rng: () => 0.5,
      fetch: async () => ({ ok: false, status: 429, text: async () => "" }),
    });
    assert.equal(withoutHeader.retryAfter, undefined);
    assert.equal(withoutHeader.retryAfterMs, 400);
    const huge = await callConfiguredProvider({
      id: "anthropic", key: "fixture", prompt: "hello",
      fetch: async () => ({ ok: false, status: 429, headers: new Headers({ "retry-after": "999999" }), text: async () => "" }),
    });
    assert.equal(huge.retryAfterMs, 60_000, "retry guidance stays bounded");
  });

  it("network failures suggest backoff and count toward the circuit", async () => {
    const circuits = new CircuitRegistry({ failureThreshold: 2 });
    const input = {
      id: "gemini" as const, key: "fixture", prompt: "hello", circuits, backoffBaseMs: 500, backoffMaxMs: 2_000, rng: () => 0.5,
      fetch: async () => { throw new Error("network down"); },
    };
    const first = await callConfiguredProvider(input);
    assert.equal(first.ok, false);
    assert.equal(first.dispatched, true);
    assert.equal(first.retryAfterMs, 500);
    assert.equal(circuits.snapshot("gemini")?.consecutiveFailures, 1);
    await callConfiguredProvider(input);
    assert.equal(circuits.snapshot("gemini")?.state, "open");
  });

  it("routeSelectedModel forwards circuit options to the selected provider", async () => {
    const now = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 1_000 });
    let calls = 0;
    const routed = await routeSelectedModel({
      id: "openrouter", prompt: "hello", env: { OPENROUTER_API_KEY: "fixture" }, circuits, now: () => now,
      fetch: async () => { calls += 1; return { ok: false, status: 503, text: async () => "" }; },
    });
    assert.equal(routed.ok, false);
    assert.equal(calls, 1);
    const again = await routeSelectedModel({
      id: "openrouter", prompt: "hello", env: { OPENROUTER_API_KEY: "fixture" }, circuits, now: () => now,
      fetch: async () => { calls += 1; return { ok: true, status: 200, text: async () => "{}" }; },
    });
    assert.equal(again.circuitOpen, true);
    assert.equal(calls, 1);
  });
});

describe("provider call caller aborts", () => {
  it("releases a half-open provider trial when the caller's own stop cancels the fetch", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let now = 4_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
    const down = await callConfiguredProvider({ id: "openai" as const, key: "fixture", prompt: "hello", circuits, now: () => now, fetch: (async () => { throw new Error("fixture down"); }) as never });
    assert.equal(down.ok, false);
    assert.equal(circuits.snapshot("openai")?.state, "open");
    now += 5_000;
    const controller = new AbortController();
    const stopped = await callConfiguredProvider({
      id: "openai" as const, key: "fixture", prompt: "hello", circuits, now: () => now, signal: controller.signal,
      fetch: (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("stopped")));
        controller.abort();
      }) as never,
    });
    assert.equal(stopped.ok, false);
    assert.equal(circuits.snapshot("openai")?.state, "closed", "an owner stop is not an upstream outage");
  });

  it("a successful status with a timed-out body read reopens a provider trial", async () => {
    let now = 3_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "openai";
    circuits.failure(key, { status: 503 });
    now += 6_000;
    const timedOut = await callConfiguredProvider({
      id: "openai", key: "fixture", prompt: "hello", circuits, now: () => now,
      fetch: async () => ({ ok: true, status: 200, text: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); } }),
    });
    assert.equal(timedOut.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open", "2xx body-read timeout must be recorded as transport failure");
  });

  it("a hosted provider stream timeout reopens its half-open circuit", async () => {
    let now = 5_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:stream-timeout:openai";
    circuits.failure(key, { status: 503 });
    now += 6_000;
    const timedOut = await callConfiguredProvider({
      id: "openai", key: "fixture", prompt: "hello", circuits, circuitKey: key, now: () => now, onDelta: () => undefined,
      fetch: async () => ({
        ok: true, status: 200, headers: new Headers({ "content-type": "text/event-stream" }),
        body: new ReadableStream({ start(controller) { controller.error(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })); } }),
        text: async () => "",
      }),
    });
    assert.equal(timedOut.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open", "stream TimeoutError must be recorded even if the request signal did not expire");
  });

  it("a successful local runner status with a timed-out body read reopens its trial", async () => {
    let now = 4_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "ollama";
    circuits.failure(key, { status: 503 });
    now += 6_000;
    const timedOut = await routeSelectedModel({
      id: "ollama", prompt: "hello", env: { LOCAL_MODEL_URL: "http://127.0.0.1:11434/api/generate" }, circuits, now: () => now,
      fetch: async () => ({ ok: true, status: 200, text: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); } }),
    });
    assert.equal(timedOut.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open", "2xx local runner body-read timeout must record transport failure");
  });

  it("a local dispatch callback throw is not an upstream outage and reports dispatched false", async () => {
    const now = 2_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000 });
    let calls = 0;
    const refused = await callConfiguredProvider({
      id: "openai", key: "fixture", prompt: "hello", circuits, circuitKey: "owner:cb-owner:openai", now: () => now,
      onDispatch: () => { throw new Error("usage journal unavailable"); },
      fetch: async () => { calls += 1; return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "ok" } }] }) }; },
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.dispatched, false, "nothing reached the provider");
    assert.equal(calls, 0, "a local callback throw must happen before any request");
    assert.equal(circuits.snapshot("owner:cb-owner:openai")?.state, "closed", "a local callback throw is not an outage");
  });
});
