import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import {
  DEFAULT_DEEP_SEARCH_TIMEOUT_MS,
  DEFAULT_SEARCH_TIMEOUT_MS,
  deepSearchTimeoutMs,
  normalizeCitations,
  performDeepResearch,
  performSearch,
  planDeepQueries,
  readBoundedSearchResponse,
  runResearch,
  SEARCH_TIMEOUT_REPLY,
  searchConfigError,
  searchTimeoutMs,
  shouldRunDeepResearch,
} from "./research.ts";

describe("research gate", () => {
  it("bounds search response bytes while streaming and cancels the oversized remainder", async () => {
    let reads = 0;
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads++;
        controller.enqueue(new Uint8Array(reads === 1 ? 2 : 1));
        if (reads === 2) controller.enqueue(new Uint8Array(40_000));
      },
      cancel() { canceled = true; },
    });
    await assert.rejects(readBoundedSearchResponse(new Response(stream), 2), /exceeded the configured size limit/i);
    assert.equal(reads, 2);
    assert.equal(canceled, true);
  });

  it("refuses a query without searching or citing", () => {
    const result = runResearch("Toledo Bend waterfront");
    assert.equal(result.ok, false);
    assert.equal(result.configured, false);
    assert.deepEqual(result.citations, []);
    assert.match(result.error, /Nothing was searched/);
  });

  it("asks for a query instead of inventing a result", () => {
    const result = runResearch("  ");
    assert.equal(result.citations.length, 0);
    assert.match(result.error, /Write what you want researched/);
  });

  it("does not call the provider when endpoint or key is missing", async () => {
    let called = 0;
    const fetchImpl = async () => {
      called += 1;
      return new Response("[]");
    };
    const neither = await performSearch({ query: "pier", fetchImpl });
    assert.equal(called, 0);
    assert.match(neither.error, /Nothing was searched/);
    const noKey = await performSearch({ query: "pier", endpoint: "https://search.example/query", fetchImpl });
    assert.equal(called, 0);
    assert.match(noKey.error, /MIND_SEARCH_KEY/);
    const noEndpoint = await performSearch({ query: "pier", key: "test-key", fetchImpl });
    assert.equal(called, 0);
    assert.match(noEndpoint.error, /MIND_SEARCH_ENDPOINT/);
    assert.match(searchConfigError(undefined, "k") ?? "", /ENDPOINT/);
    assert.match(searchConfigError("https://x", undefined) ?? "", /KEY/);
    assert.equal(searchConfigError("https://x", "k"), null);
  });

  it("keeps only http citations the provider returned", async () => {
    const result = await performSearch({
      query: "pier",
      endpoint: "https://search.example/query",
      key: "test-key",
      deep: false,
      fetchImpl: async (url, init) => {
        assert.equal(url, "https://search.example/query");
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-key");
        return Response.json({
          results: [
            { title: "Pier guide", url: "https://example.com/pier" },
            { title: "Bad", url: "javascript:alert(1)" },
            { title: "", url: "https://example.com/empty" },
            { title: "Notes", url: "not a url" },
          ],
        });
      },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.citations.map(({ title, url }) => ({ title, url })), [{ title: "Pier guide", url: "https://example.com/pier" }]);
    assert.equal(result.citations[0].query, "pier");
    assert.equal(result.citations[0].verification, "search-result-only");
    assert.ok(Number.isFinite(Date.parse(result.citations[0].retrievedAt!)));
    assert.equal(JSON.stringify(result).includes("test-key"), false);
  });

  it("does not invent citations when the provider fails or returns nothing usable", async () => {
    const failed = await performSearch({
      query: "pier",
      endpoint: "https://search.example/query",
      key: "test-key",
      deep: false,
      fetchImpl: async () => new Response("no", { status: 503 }),
    });
    assert.equal(failed.ok, false);
    assert.deepEqual(failed.citations, []);
    assert.match(failed.error, /503/);
    const empty = await performSearch({
      query: "pier",
      endpoint: "https://search.example/query",
      key: "test-key",
      deep: false,
      fetchImpl: async () => Response.json({ results: [{ title: "Skip", url: "file:///tmp/secret" }] }),
    });
    assert.deepEqual(empty.citations, []);
    assert.equal(normalizeCitations("nope").length, 0);
  });
});

describe("deep research", () => {
  it("plans several queries and merges real citations only", async () => {
    assert.ok(planDeepQueries("Toledo Bend marina zoning").length >= 2);
    assert.equal(shouldRunDeepResearch("short", false), false);
    assert.equal(shouldRunDeepResearch("x".repeat(160)), true);
    assert.equal(shouldRunDeepResearch("please deep research this topic"), true);

    let calls = 0;
    const result = await performDeepResearch({
      query: "Toledo Bend marina zoning",
      endpoint: "https://search.example/query",
      key: "test-key",
      fetchImpl: async (_url, init) => {
        calls += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
        return Response.json({
          results: [{ title: `Hit ${calls}`, url: `https://example.com/${calls}?q=${encodeURIComponent(body.query ?? "")}` }],
        });
      },
    });
    assert.equal(result.ok, true);
    assert.ok(calls >= 2);
    assert.ok((result.steps?.length ?? 0) >= 2);
    assert.ok(result.citations.every((item) => item.url.startsWith("https://")));
    assert.match(result.summary ?? "", /Deep research used/);
    assert.equal(JSON.stringify(result).includes("test-key"), false);
  });

  it("refuses deep research when env is incomplete and never invents citations", async () => {
    let called = false;
    const result = await performDeepResearch({
      query: "topic",
      endpoint: "https://search.example/query",
      fetchImpl: async () => {
        called = true;
        return Response.json({ results: [{ title: "X", url: "https://example.com" }] });
      },
    });
    assert.equal(called, false);
    assert.equal(result.ok, false);
    assert.deepEqual(result.citations, []);
    assert.match(result.error, /MIND_SEARCH_KEY/);
  });
});

describe("search timeouts", () => {
  const hangForeverFetch = ((_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return;
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    })) as typeof fetch;

  it("single search aborts a hang-forever fetch at the per-query budget (fake timers)", async () => {
    mock.timers.enable({ apis: ["setTimeout"], now: 0 });
    try {
      const pending = performSearch({
        query: "pier",
        endpoint: "https://search.example/query",
        key: "test-key",
        deep: false,
        timeoutMs: 1_000,
        fetchImpl: hangForeverFetch,
      });
      mock.timers.tick(1_000);
      const result = await pending;
      assert.equal(result.ok, false);
      assert.deepEqual(result.citations, []);
      assert.equal(result.error, SEARCH_TIMEOUT_REPLY);
    } finally {
      mock.timers.reset();
    }
  });

  it("deep research aborts when the overall budget elapses (fake timers)", async () => {
    mock.timers.enable({ apis: ["setTimeout"], now: 0 });
    try {
      const pending = performDeepResearch({
        query: "Toledo Bend marina zoning overview",
        endpoint: "https://search.example/query",
        key: "test-key",
        timeoutMs: 5_000,
        deepTimeoutMs: 2_000,
        fetchImpl: hangForeverFetch,
      });
      mock.timers.tick(2_000);
      const result = await pending;
      assert.equal(result.ok, false);
      assert.deepEqual(result.citations, []);
      assert.equal(result.error, SEARCH_TIMEOUT_REPLY);
      assert.equal(JSON.stringify(result).includes("test-key"), false);
    } finally {
      mock.timers.reset();
    }
  });

  it("env overrides apply (≥1000) and reject tiny values", () => {
    assert.equal(searchTimeoutMs({}), DEFAULT_SEARCH_TIMEOUT_MS);
    assert.equal(deepSearchTimeoutMs({}), DEFAULT_DEEP_SEARCH_TIMEOUT_MS);
    assert.equal(searchTimeoutMs({ MIND_SEARCH_TIMEOUT_MS: "12000" }), 12_000);
    assert.equal(deepSearchTimeoutMs({ MIND_SEARCH_DEEP_TIMEOUT_MS: "60000" }), 60_000);
    assert.equal(searchTimeoutMs({ MIND_SEARCH_TIMEOUT_MS: "50" }), DEFAULT_SEARCH_TIMEOUT_MS);
    assert.equal(deepSearchTimeoutMs({ MIND_SEARCH_DEEP_TIMEOUT_MS: "nope" }), DEFAULT_DEEP_SEARCH_TIMEOUT_MS);
  });
});

describe("research provider circuit breaker", () => {
  it("pauses configured search after repeated upstream failures and recovers after the cooldown", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = "owner:owner-r:research:configured";
    let calls = 0;
    let fail = true;
    const fetchImpl = (async () => {
      calls += 1;
      if (fail) return new Response("", { status: 503 });
      return Response.json({ results: [{ title: "Source", url: "https://example.test/a" }] });
    }) as unknown as typeof fetch;
    const input = { query: "weather", endpoint: "https://search.example.test/query", key: "fixture-key", fetchImpl, circuits, circuitKey: key };

    for (let attempt = 0; attempt < 2; attempt++) {
      const failed = await performSearch(input);
      assert.equal(failed.ok, false);
    }
    assert.equal(circuits.snapshot(key)?.state, "open");
    const callsBeforePause = calls;
    const paused = await performSearch(input);
    assert.equal(paused.ok, false);
    assert.match(paused.error, /paused after repeated upstream failures/);
    assert.equal(calls, callsBeforePause, "an open circuit makes no request");

    clock += 6_000;
    fail = false;
    const recovered = await performSearch(input);
    assert.equal(recovered.ok, true);
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });

  it("pauses xAI web search after repeated upstream failures without contacting the provider", async () => {
    const { searchWithGrok } = await import("./xai-search.ts");
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = "owner:owner-r:research:xai";
    let calls = 0;
    let fail = true;
    const fetchImpl = (async () => {
      calls += 1;
      if (fail) return new Response(JSON.stringify({ error: { message: "upstream down" } }), { status: 503 });
      return Response.json({ output: [{ content: [{ type: "output_text", text: "Annotated", annotations: [{ type: "url_citation", title: "Source", url: "https://example.test/b", start_index: 0, end_index: 9 }] }] }] });
    }) as unknown as typeof fetch;
    const options = { apiKey: "fixture-key", fetchImpl, circuits, circuitKey: key };

    for (let attempt = 0; attempt < 2; attempt++) {
      const failed = await searchWithGrok("fixture research", options);
      assert.equal(failed.ok, false);
    }
    assert.equal(circuits.snapshot(key)?.state, "open");
    const callsBeforePause = calls;
    const paused = await searchWithGrok("fixture research", options);
    assert.equal(paused.ok, false);
    assert.match(paused.error, /paused after repeated upstream failures/);
    assert.equal(calls, callsBeforePause, "an open circuit makes no request");

    clock += 6_000;
    fail = false;
    const recovered = await searchWithGrok("fixture research", options);
    assert.equal(recovered.ok, true);
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });
});

describe("research search trial resolution after the status line arrived", () => {
  it("settles a half-open configured search trial when the response body is unreadable", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 2_500_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:owner-r2:research:configured";
    const input = (fetchImpl: typeof fetch) => ({ query: "weather", endpoint: "https://search.example.test/query", key: "fixture-key", fetchImpl, circuits, circuitKey: key });
    await performSearch(input((async () => new Response("", { status: 503 })) as unknown as typeof fetch));
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    // 2xx status line with a body that breaks mid-read.
    const broken = (async () => ({
      ok: true, status: 200,
      headers: new Headers(),
      text: async () => { throw new TypeError("body stream terminated"); },
    })) as unknown as typeof fetch;
    const unreadable = await performSearch(input(broken));
    assert.equal(unreadable.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 2xx whose body broke is a shape defect, not an outage");
  });
});

describe("owner-stopped research search trials", () => {
  it("closes a half-open configured search trial when the caller's own stop interrupts the fetch", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 2_600_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:owner-r3:research:configured";
    const base = { query: "weather", endpoint: "https://search.example.test/query", key: "fixture-key", circuits, circuitKey: key };
    await performSearch({ ...base, fetchImpl: (async () => new Response("", { status: 503 })) as unknown as typeof fetch });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const stop = new AbortController();
    const stopped = await performSearch({
      ...base, signal: stop.signal,
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        stop.abort();
        throw new DOMException("The operation was aborted.", "AbortError");
        void init;
      }) as unknown as typeof fetch,
    });
    assert.equal(stopped.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "an owner stop is not an upstream outage");
  });
});

describe("research search body-read deadline", () => {
  it("records an upstream failure when the configured search body read times out during a half-open trial", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 2_700_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:owner-r4:research:configured";
    const base = { query: "weather", endpoint: "https://search.example.test/query", key: "fixture-key", circuits, circuitKey: key };
    await performSearch({ ...base, fetchImpl: (async () => new Response("", { status: 503 })) as unknown as typeof fetch });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const timedOutBody = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      text: async () => { throw new DOMException("The operation timed out", "TimeoutError"); },
    })) as unknown as typeof fetch;
    const result = await performSearch({ ...base, fetchImpl: timedOutBody });
    assert.equal(result.ok, false);
    assert.match(result.error, /timed out/i);
    assert.equal(circuits.snapshot(key)?.state, "open", "a body-read timeout is an upstream outage, not a lease left held");
  });
});
