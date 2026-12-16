import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyzeImage } from "./image-analyze.ts";

const imageBase64 = Buffer.concat([Buffer.from("ffd8ff", "hex"), Buffer.alloc(97)]).toString("base64");

describe("image analysis", () => {
  it("does not call a provider when no vision key is set", async () => {
    let called = false;
    const result = await analyzeImage({
      name: "dock.png",
      bytes: 100,
      imageBase64,
      visionKey: undefined,
      fetch: async () => {
        called = true;
        return { ok: true, status: 200, text: async () => "a lake" };
      },
    });
    assert.equal(called, false);
    assert.equal(result.analyzed, false);
    assert.match(result.error, /Nothing was analyzed/);
  });

  it("cancels oversized vision response streams before parsing partial model text", async () => {
    let reads = 0;
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads++;
        controller.enqueue(new Uint8Array(reads === 1 ? 500_000 : 1));
        if (reads === 2) controller.enqueue(new Uint8Array(20_000));
      },
      cancel() { canceled = true; },
    });
    const result = await analyzeImage({
      name: "dock.jpg", bytes: 100, imageBase64, visionKey: "vision-key",
      fetch: async () => ({ ok: true, status: 200, text: async () => "", body: stream }),
    });
    assert.equal(result.analyzed, false);
    assert.equal(reads, 2);
    assert.equal(canceled, true);
    assert.match(result.error, /oversized reply/i);
  });

  it("returns only the provider text and does not invent a reply on failure", async () => {
    const ok = await analyzeImage({
      name: "dock.png",
      bytes: 100,
      imageBase64,
      visionKey: "vision-key",
      fetch: async (url, init) => {
        assert.match(url, /openai/);
        assert.match(JSON.stringify(init?.headers), /vision-key/);
        assert.match(String(init?.body), /image\/jpeg/);
        return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "A dock." } }] }) };
      },
    });
    assert.equal(ok.analyzed, true);
    assert.equal(ok.text, "A dock.");
    const failed = await analyzeImage({
      name: "dock.png",
      bytes: 100,
      imageBase64,
      visionKey: "vision-key",
      fetch: async () => ({ ok: false, status: 401, text: async () => "" }),
    });
    assert.equal(failed.analyzed, false);
    assert.equal(failed.text, "");
    assert.match(failed.error, /Nothing was invented/);
  });
});

describe("image analysis circuit breaker", () => {
  it("pauses vision after repeated upstream failures and makes no request while open", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = "owner:owner-v:vision:image";
    let calls = 0;
    let fail = true;
    const fetchImpl = async () => {
      calls += 1;
      if (fail) return { ok: false, status: 503, text: async () => "" };
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "A dock." } }] }) };
    };
    const input = { name: "dock.png", bytes: 100, imageBase64, visionKey: "vision-key", fetch: fetchImpl, circuits, circuitKey: key };

    for (let attempt = 0; attempt < 2; attempt++) {
      const failed = await analyzeImage(input);
      assert.equal(failed.analyzed, false);
    }
    assert.equal(circuits.snapshot(key)?.state, "open");
    const callsBeforePause = calls;
    const paused = await analyzeImage(input);
    assert.equal(paused.analyzed, false);
    assert.match(paused.error, /paused after repeated upstream failures/);
    assert.equal(calls, callsBeforePause, "an open circuit makes no request");

    clock += 6_000;
    fail = false;
    const recovered = await analyzeImage(input);
    assert.equal(recovered.analyzed, true);
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });
});

describe("image analysis half-open trial resolution", () => {
  it("closes on a 2xx empty reply and on a client refusal", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 40_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:owner-img:vision:image";
    const reply = (status: number, content: string) => (async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status })) as unknown as Parameters<typeof analyzeImage>[0]["fetch"];
    const run = (status: number, content: string) => analyzeImage({
      name: "dock.png", bytes: 100, imageBase64, visionKey: "vision-key",
      fetch: reply(status, content), circuits, circuitKey: key,
    });
    const opened = await run(503, "");
    assert.equal(opened.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    // A 2xx with an empty reply is a live endpoint answer, not an outage.
    await run(200, "");
    assert.equal(circuits.snapshot(key)?.state, "closed");
    // And a client refusal also resolves the trial.
    await run(503, "");
    clock += 5_000;
    await run(400, "");
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });
});

describe("image analysis broken body trial resolution", () => {
  it("releases a half-open trial when a 2xx body breaks mid-read", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 41_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:owner-img:vision:body";
    const open = (async () => new Response("", { status: 503 })) as unknown as Parameters<typeof analyzeImage>[0]["fetch"];
    const broken = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      text: async () => { throw new TypeError("body stream broke"); },
    })) as unknown as Parameters<typeof analyzeImage>[0]["fetch"];
    await analyzeImage({ name: "dock.png", bytes: 100, imageBase64, visionKey: "vision-key", fetch: open, circuits, circuitKey: key });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    const result = await analyzeImage({ name: "dock.png", bytes: 100, imageBase64, visionKey: "vision-key", fetch: broken, circuits, circuitKey: key });
    assert.equal(result.analyzed, false);
    assert.match(result.error, /unreadable reply/);
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });
});

describe("image analysis body-read timeout", () => {
  it("records an outage when the 2xx body read is aborted by the request deadline", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 42_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:owner-img:vision:timeout";
    const open = (async () => new Response("", { status: 503 })) as unknown as Parameters<typeof analyzeImage>[0]["fetch"];
    const timedOut = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      text: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    })) as unknown as Parameters<typeof analyzeImage>[0]["fetch"];
    await analyzeImage({ name: "dock.png", bytes: 100, imageBase64, visionKey: "vision-key", fetch: open, circuits, circuitKey: key });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    const result = await analyzeImage({ name: "dock.png", bytes: 100, imageBase64, visionKey: "vision-key", fetch: timedOut, circuits, circuitKey: key });
    assert.equal(result.analyzed, false);
    assert.match(result.error, /timed out/);
    assert.equal(circuits.snapshot(key)?.state, "open", "a body-read timeout must stay an outage");

    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    const controller = new AbortController();
    const normalizedAbort = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      text: async () => {
        controller.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      },
    })) as unknown as Parameters<typeof analyzeImage>[0]["fetch"];
    const normalized = await analyzeImage({ name: "dock.png", bytes: 100, imageBase64, visionKey: "vision-key", fetch: normalizedAbort, circuits, circuitKey: key, signal: controller.signal });
    assert.match(normalized.error, /timed out/i);
    assert.equal(circuits.snapshot(key)?.state, "open", "normalized timeout abort must reopen the half-open vision trial");
  });
});
