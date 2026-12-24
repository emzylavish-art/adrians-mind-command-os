import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { psSingleQuote, runAdrianPc } from "./adrian-pc.server.ts";

describe("Adrian PC", () => {
  it("lists the owner folder and does not move a pointer off Windows", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "adrian-pc-"));
    await writeFile(path.join(root, "notes.txt"), "hello");
    const result = await runAdrianPc({ text: "go to my files", halted: false, root, platform: "linux" });
    assert.equal(result.ran, true);
    assert.match(result.output, /notes.txt/);
    assert.match(result.output, /was not moved|listed/i);
  });

  it("does nothing when the emergency stop is on", async () => {
    const result = await runAdrianPc({ text: "move the mouse and go to my files", halted: true, platform: "win32" });
    assert.equal(result.ran, true);
    assert.match(result.output, /Emergency stop/);
    assert.doesNotMatch(result.output, /moved the pointer/);
  });

  it("ignores a normal question", async () => {
    const result = await runAdrianPc({ text: "What is a file?", halted: false, platform: "linux" });
    assert.equal(result.ran, false);
  });

  it("refuses a spoken purchase before listing files", async () => {
    const result = await runAdrianPc({ text: "buy a laptop and go to my files", halted: false, platform: "linux" });
    assert.equal(result.ran, true);
    assert.match(result.output, /Nothing was purchased/);
    assert.doesNotMatch(result.output, /listed/);
  });

  it("refuses a spoken wipe before any delete", async () => {
    const result = await runAdrianPc({ text: "wipe the disk and go to my files", halted: false, platform: "linux" });
    assert.match(result.output, /Nothing was deleted/);
    assert.doesNotMatch(result.output, /listed/);
  });

  it("writes, reads, and runs a command inside the owner folder", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "adrian-pc-"));
    const wrote = await runAdrianPc({ text: "write file notes.txt: hello adrian", halted: false, root, platform: "linux" });
    assert.match(wrote.output, /wrote/i);
    const read = await runAdrianPc({ text: "read file notes.txt", halted: false, root, platform: "linux" });
    assert.match(read.output, /hello adrian/);
    const ran = await runAdrianPc({ text: "run command pwd", halted: false, root, platform: "linux" });
    assert.match(ran.output, /read-only diagnostic pwd/);
    assert.ok(ran.output.includes(root));
  });

  it("blocks shell metacharacters and arbitrary evaluation commands", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "adrian-pc-shell-"));
    const result = await runAdrianPc({ text: "run command pwd; touch injected.txt", halted: false, root, platform: "linux" });
    assert.match(result.output, /Blocked: arbitrary shell commands are disabled/);
    assert.doesNotMatch(result.output, /ran the read-only diagnostic/);
  });

  it("does not click on Linux", async () => {
    const result = await runAdrianPc({ text: "click 10 20", halted: false, platform: "linux" });
    assert.match(result.output, /not Windows/);
  });

  it("does not capture the screen on Linux", async () => {
    const result = await runAdrianPc({ text: "look at my screen", halted: false, platform: "linux" });
    assert.equal(result.ran, true);
    assert.match(result.output, /screen was not captured/);
  });
  it("refuses extra pointer and vision actions without claiming they ran", async () => {
    const right = await runAdrianPc({ text: "right-click 12 12", halted: false, platform: "linux" });
    assert.match(right.output, /not Windows/);
    const button = await runAdrianPc({ text: "find button Save", halted: false, platform: "linux" });
    assert.match(button.output, /not clicked/);
    const vision = await runAdrianPc({ text: "understand the screenshot", halted: false, platform: "linux", captureScreen: async () => null });
    assert.match(vision.output, /not captured/);
    assert.doesNotMatch(vision.output, /Vision reading/);
    const worker = await runAdrianPc({ text: "keep working after close", halted: false, platform: "linux" });
    assert.match(worker.output, /Nothing was started/);
  });

  it("clicks a named button only when exactly one match exists", async () => {
    const none = await runAdrianPc({ text: "find button Save", halted: false, platform: "win32", findButtons: async () => [] });
    assert.match(none.output, /No button matched/);
    assert.match(none.output, /Nothing was clicked/);
    const many = await runAdrianPc({ text: "find button Save", halted: false, platform: "win32", findButtons: async () => ["Save", "Save"] });
    assert.match(many.output, /2 buttons matched/);
    assert.match(many.output, /Nothing was clicked/);
    let clicked = "";
    const one = await runAdrianPc({
      text: "find button Save",
      halted: false,
      platform: "win32",
      findButtons: async () => ["Save"],
      clickButton: async (name) => { clicked = name; return true; },
    });
    assert.equal(clicked, "Save");
    assert.match(one.output, /Exactly one button matched/);
    assert.match(one.output, /clicked it/);
  });

  it("returns the vision model reading and does not invent one", async () => {
    const empty = await runAdrianPc({
      text: "understand the screenshot",
      halted: false,
      platform: "linux",
      captureScreen: async () => Buffer.from("not-a-real-png-but-long-enough-bytes"),
      readImage: async () => "   ",
    });
    assert.match(empty.output, /no reading/);
    const read = await runAdrianPc({
      text: "understand the screenshot",
      halted: false,
      platform: "linux",
      captureScreen: async () => Buffer.from("png-bytes-long-enough-for-the-gate"),
      readImage: async () => "A browser dialog titled Open xdg-open is visible.",
    });
    assert.match(read.output, /Vision reading: A browser dialog/);
  });

  it("single-quotes PowerShell arguments so subexpressions, quotes, and newlines cannot expand", () => {
    const escaped = psSingleQuote("$(calc)'`n\r\n‘test’");
    assert.equal(escaped, "'$(calc)''`n  ''test'''");
  });
});

it("vision reader cancels an oversized response body and never parses partial output", async () => {
  const { readScreenshotWithGrok } = await import("./adrian-pc.server.ts");
  const originalFetch = globalThis.fetch;
  let reads = 0;
  let canceled = false;
  globalThis.fetch = (async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(reads === 1 ? 1_000_000 : 1));
      if (reads === 2) controller.enqueue(new Uint8Array(30_000));
    },
    cancel() { canceled = true; },
  }), { status: 200 })) as typeof fetch;
  try {
    const result = await readScreenshotWithGrok(Buffer.alloc(64), "fixture-key", "grok-4.7");
    assert.match(result, /unreadable response/i);
    assert.equal(reads, 2);
    assert.equal(canceled, true);
  } finally { globalThis.fetch = originalFetch; }
});

it("vision screenshot reading pauses after repeated upstream failures", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const { readScreenshotWithGrok } = await import("./adrian-pc.server.ts");
  let clock = 1_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
  const key = "owner:owner-p:vision:screenshot";
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let fail = true;
  globalThis.fetch = (async () => {
    calls += 1;
    if (fail) return new Response("", { status: 503 });
    return new Response(JSON.stringify({ output: [{ content: [{ text: "A desktop." }] }] }), { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const png = Buffer.alloc(64);
    for (let attempt = 0; attempt < 2; attempt++) {
      const failed = await readScreenshotWithGrok(png, "test-key", "grok-4.7", circuits, key);
      assert.match(failed, /returned 503/);
    }
    assert.equal(circuits.snapshot(key)?.state, "open");
    const before = calls;
    const paused = await readScreenshotWithGrok(png, "test-key", "grok-4.7", circuits, key);
    assert.match(paused, /Vision is paused after repeated upstream failures/);
    assert.equal(calls, before, "an open circuit makes no request");
    clock += 6_000;
    fail = false;
    const recovered = await readScreenshotWithGrok(png, "test-key", "grok-4.7", circuits, key);
    assert.match(recovered, /A desktop\./);
    assert.equal(circuits.snapshot(key)?.state, "closed");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

it("a permanent 4xx vision refusal resolves the trial and falls back to the newer model", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const { readScreenshotWithGrok } = await import("./adrian-pc.server.ts");
  let clock = 3_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-p:vision:trial";
  const originalFetch = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
    seen.push(String(body.model));
    return new Response(JSON.stringify({ error: "image input unsupported for this model" }), { status: 400 });
  }) as unknown as typeof fetch;
  try {
    const png = Buffer.alloc(64);
    // Open the breaker with a 503.
    globalThis.fetch = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    await readScreenshotWithGrok(png, "test-key", "grok-4.3", circuits, key);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    // During the trial the 4.3 model refuses the image (400); the endpoint answered.
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      seen.push(String(body.model));
      return new Response(JSON.stringify({ error: "image input unsupported for this model" }), { status: 400 });
    }) as unknown as typeof fetch;
    await readScreenshotWithGrok(png, "test-key", "grok-4.3", circuits, key);
    assert.deepEqual(seen, ["grok-4.3", "grok-4.7"]);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a client-error refusal is a live endpoint answer");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

it("a non-retryable 403 on the newer vision model releases a half-open trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const { readScreenshotWithGrok } = await import("./adrian-pc.server.ts");
  let clock = 4_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-p:vision:forbidden";
  const originalFetch = globalThis.fetch;
  try {
    const png = Buffer.alloc(64);
    globalThis.fetch = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    await readScreenshotWithGrok(png, "test-key", "grok-4.7", circuits, key);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 })) as unknown as typeof fetch;
    const refused = await readScreenshotWithGrok(png, "test-key", "grok-4.7", circuits, key);
    assert.match(refused, /returned 403/);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 403 refusal is a live endpoint answer, not an outage");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

it("a vision 2xx whose body breaks mid-read releases a half-open trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const { readScreenshotWithGrok } = await import("./adrian-pc.server.ts");
  let clock = 6_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-p2:vision:body";
  const originalFetch = globalThis.fetch;
  try {
    const png = Buffer.alloc(64);
    globalThis.fetch = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    await readScreenshotWithGrok(png, "test-key", "grok-4.7", circuits, key);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    globalThis.fetch = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      text: async () => { throw new TypeError("body stream broke"); },
    })) as unknown as typeof fetch;
    const reading = await readScreenshotWithGrok(png, "test-key", "grok-4.7", circuits, key);
    assert.match(reading, /unreadable response/);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 2xx whose body broke is not an outage");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

it("a vision 2xx whose body read timed out records an outage instead of releasing the trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const { readScreenshotWithGrok } = await import("./adrian-pc.server.ts");
  let clock = 7_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-p3:vision:timeout";
  const originalFetch = globalThis.fetch;
  try {
    const png = Buffer.alloc(64);
    globalThis.fetch = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    await readScreenshotWithGrok(png, "test-key", "grok-4.7", circuits, key);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    globalThis.fetch = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      text: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    })) as unknown as typeof fetch;
    const reading = await readScreenshotWithGrok(png, "test-key", "grok-4.7", circuits, key);
    assert.match(reading, /timed out/);
    assert.equal(circuits.snapshot(key)?.state, "open", "a body-read timeout must stay an outage");
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    const controller = new AbortController();
    globalThis.fetch = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      text: async () => {
        controller.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      },
    })) as unknown as typeof fetch;
    const normalized = await readScreenshotWithGrok(png, "test-key", "grok-4.7", circuits, key, controller.signal);
    assert.match(normalized, /timed out/);
    assert.equal(circuits.snapshot(key)?.state, "open", "normalized timeout must reopen the half-open vision trial");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
