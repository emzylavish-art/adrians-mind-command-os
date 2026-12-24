import assert from "node:assert/strict";
import { it } from "node:test";
import { extractResearchAnswer, researchEvidenceFromResponse, searchWithGrok } from "./xai-search.ts";

it("keeps provider summary and links five explicitly cited spans to their own sources", async () => {
  const claims = Array.from({ length: 5 }, (_, i) => ({ text: `Finding ${i + 1}`, url: `https://example.com/${i + 1}` }));
  const result = await searchWithGrok("fixture research", { apiKey: "fixture-not-real", fetchImpl: async () => Response.json({ output: [{ content: claims.map((claim) => ({ type: "output_text", text: claim.text, annotations: [{ type: "url_citation", title: claim.text, url: claim.url, start_index: 0, end_index: claim.text.length }] })) }] }) });
  assert.equal(result.ok, true);
  assert.equal(result.claims?.length, 5);
  assert.equal(result.summary, claims.map((claim) => claim.text).join("\n"));
  for (let i = 0; i < 5; i++) assert.deepEqual(result.claims?.[i], { text: claims[i].text, sourceUrls: [claims[i].url], kind: "provider-cited" });
});

it("does not turn unrelated bibliography links or invalid spans into claim verification", () => {
  const result = researchEvidenceFromResponse({ output_text: "Unverified conclusion", citations: ["https://example.com"], output: [{ content: [{ text: "Claim", annotations: [{ url: "https://example.com", start_index: -1, end_index: 100 }] }] }] }, [{ title: "Link", url: "https://example.com" }]);
  assert.equal(result.summary, "Unverified conclusion");
  assert.deepEqual(result.claims, []);
});


it("converts provider character offsets and keeps citation markers out of the findings", () => {
  const text = "🌍 First claim [1](https://docs.example/)";
  const url = "https://docs.example";
  const response = { output: [{ content: [{ text, annotations: [
    { url, start_index: 2, end_index: 13 },
    { url, start_index: 14, end_index: [...text].length },
  ] }] }] };
  const answer = extractResearchAnswer(response);
  const marker = answer.annotations[1]!;
  assert.equal(text.slice(marker.start!, marker.end!), "[1](https://docs.example/)");
  const evidence = researchEvidenceFromResponse(response, [{ title: "Docs", url: url + "/" }]);
  assert.deepEqual(evidence.claims, [{ text: "First claim", sourceUrls: [url + "/"], kind: "provider-cited" }]);
});


it("rejects oversized xAI search responses before parsing them", async () => {
  const result = await searchWithGrok("fixture research", {
    apiKey: "fixture-not-real",
    fetchImpl: async () => new Response(JSON.stringify({ output_text: "x".repeat(500_100) })),
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.citations, []);
  assert.match(result.error, /too large/i);
});

it("maps an aborted timeout to an honest research timeout", async () => {
  const controller = new AbortController();
  controller.abort(new DOMException("The operation timed out", "TimeoutError"));
  const result = await searchWithGrok("fixture research", {
    apiKey: "fixture-not-real",
    signal: controller.signal,
    fetchImpl: async (_url, init) => {
      if (init?.signal?.aborted) throw init.signal.reason;
      return Response.json({});
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.citations, []);
  assert.match(result.error, /timed out/i);
});

it("reports an owner stop separately from an upstream search timeout", async () => {
  const controller = new AbortController();
  controller.abort(new DOMException("Stopped", "AbortError"));
  const result = await searchWithGrok("fixture research", {
    apiKey: "fixture-not-real",
    signal: controller.signal,
    fetchImpl: async (_url, init) => {
      if (init?.signal?.aborted) throw init.signal.reason;
      return Response.json({});
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.citations, []);
  assert.match(result.error, /stopped/i);
});

it("xai search half-open trials close on a 2xx with no citations and on a client refusal", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 50_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-s:research:search";
  const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const run = (status: number, body: unknown) => searchWithGrok("fixture query", { apiKey: "fixture-not-real", fetchImpl: reply(status, body), circuits, circuitKey: key });
  const opened = await run(503, {});
  assert.equal(opened.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  // A 2xx with no usable sources still means the search endpoint answered.
  const empty = await run(200, { output: [] });
  assert.equal(empty.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed");
  await run(503, {});
  clock += 5_000;
  await run(400, { error: "bad request" });
  assert.equal(circuits.snapshot(key)?.state, "closed");
});

it("xai search trials close on an unreadable 2xx body and an oversize body", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 51_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-s2:research:search";
  const opts = { apiKey: "fixture-not-real", circuits, circuitKey: key };
  const failing = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
  await searchWithGrok("fixture query", { ...opts, fetchImpl: failing });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const unreadable = await searchWithGrok("fixture query", { ...opts, fetchImpl: (async () => new Response("<html>bad gateway page</html>", { status: 200 })) as unknown as typeof fetch });
  assert.equal(unreadable.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "an unreadable 2xx body is a shape defect, not an outage");
  await searchWithGrok("fixture query", { ...opts, fetchImpl: failing });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const oversize = await searchWithGrok("fixture query", { ...opts, fetchImpl: (async () => new Response("x".repeat(3_000_000), { status: 200 })) as unknown as typeof fetch });
  assert.equal(oversize.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "an oversize 2xx body is a shape defect, not an outage");
});

it("closes a half-open xAI search trial when the caller's own stop interrupts the fetch", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 52_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-s3:research:search";
  const opts = { apiKey: "fixture-not-real", circuits, circuitKey: key };
  await searchWithGrok("fixture query", { ...opts, fetchImpl: (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const stop = new AbortController();
  const stopped = await searchWithGrok("fixture query", {
    ...opts, signal: stop.signal,
    fetchImpl: (async () => { stop.abort(); throw new DOMException("The operation was aborted.", "AbortError"); }) as unknown as typeof fetch,
  });
  assert.equal(stopped.ok, false);
  assert.match(stopped.error, /stopped/i);
  assert.equal(circuits.snapshot(key)?.state, "closed", "an owner stop is not an upstream outage");
});

it("records an upstream failure when the xAI search body read times out", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 53_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-s4:research:search";
  const opts = { apiKey: "fixture-not-real", circuits, circuitKey: key };
  await searchWithGrok("fixture query", { ...opts, fetchImpl: (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const timedOutBody = (async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("{")); controller.error(new DOMException("The operation timed out", "TimeoutError")); },
  }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  const result = await searchWithGrok("fixture query", { ...opts, fetchImpl: timedOutBody });
  assert.equal(result.ok, false);
  assert.match(result.error, /timed out/i);
  assert.equal(circuits.snapshot(key)?.state, "open", "a body-read timeout is an upstream outage, not a lease left held");
});

it("records an upstream failure when the caller's own timeout budget aborts the xAI search fetch", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 54_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-s5:research:search";
  const opts = { apiKey: "fixture-not-real", circuits, circuitKey: key };
  await searchWithGrok("fixture query", { ...opts, fetchImpl: (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const stop = new AbortController();
  stop.abort(new DOMException("The operation timed out", "TimeoutError"));
  const result = await searchWithGrok("fixture query", { ...opts, signal: stop.signal, fetchImpl: (async () => { throw stop.signal.reason; }) as unknown as typeof fetch });
  assert.equal(result.ok, false);
  assert.match(result.error, /timed out/i);
  assert.equal(circuits.snapshot(key)?.state, "open", "a timed-out caller budget is an outage, not a lease left held");
});
