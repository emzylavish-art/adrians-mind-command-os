import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_OLLAMA_BASE, OLLAMA_UNREACHABLE, ollamaUnreachableMessage, probeOllamaConductor, runOllamaConductor } from "./ollama-conductor.ts";

describe("ollama conductor", () => {
  it("returns a clear unreachable error that names the URL", async () => {
    const result = await runOllamaConductor("hello", {
      baseUrl: "http://127.0.0.1:11434",
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.unreachable, true);
      assert.match(result.error, /Orchestrator needs Ollama running locally/);
      assert.match(result.error, /http:\/\/127\.0\.0\.1:11434/);
      assert.match(result.error, /Switch Voice mode to Direct/);
      assert.equal(result.error, ollamaUnreachableMessage(DEFAULT_OLLAMA_BASE));
    }
  });

  it("includes a custom base URL in the unreachable message", async () => {
    // Non-loopback bases require allowRemote (SSRF guard); unreachable text must still name the URL.
    const result = await runOllamaConductor("hello", {
      baseUrl: "http://192.168.1.10:11434/",
      allowRemote: true,
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.unreachable, true);
      assert.equal(result.error, ollamaUnreachableMessage("http://192.168.1.10:11434"));
    }
  });

  it("returns conductor text from a mocked Ollama chat response", async () => {
    const result = await runOllamaConductor("say hi", {
      model: "mock-llama",
      fetchImpl: async () =>
        new Response(JSON.stringify({ model: "mock-llama", message: { content: "Hello there." } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.text, "Hello there.");
      assert.equal(result.model, "mock-llama");
    }
  });

  it("handles null, array, non-string content, and control-only JSON payloads without throwing", async () => {
    for (const body of ["null", "[]", '"str"', JSON.stringify({ message: { content: 123 } }), JSON.stringify({ message: { content: "\u0000\u202e   " } })]) {
      const result = await runOllamaConductor("say hi", {
        fetchImpl: async () => new Response(body, { status: 200 }),
      });
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.unreachable, false);
    }
  });

  it("normalizes invalid timeoutMs and blank model without crashing", async () => {
    let sentBody = "";
    const result = await runOllamaConductor("say hi", {
      model: "   ",
      timeoutMs: Number.NaN,
      fetchImpl: async (_url, init) => {
        sentBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ model: "   ", message: { content: "\u0007Hi!\u202e" } }), { status: 200 });
      },
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.text, "Hi!");
      assert.equal(result.model, "llama3.2");
    }
    assert.equal(JSON.parse(sentBody).model, "llama3.2");
  });

  it("probe returns unreachable without crashing when Ollama is down", async () => {
    const result = await probeOllamaConductor({
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.unreachable, true);
      assert.equal(result.error, OLLAMA_UNREACHABLE);
    }
  });

  it("probe names custom base URL in unreachable error and normalizes invalid timeoutMs", async () => {
    const result = await probeOllamaConductor({
      baseUrl: "http://127.0.0.1:11435/",
      timeoutMs: -5,
      fetchImpl: async () => new Response("down", { status: 503 }),
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.unreachable, true);
      assert.equal(result.error, ollamaUnreachableMessage("http://127.0.0.1:11435"));
    }
  });

  it("rejects a remote Ollama host with visible text (SSRF guard)", async () => {
    let called = false;
    const result = await probeOllamaConductor({
      baseUrl: "http://169.254.169.254/",
      fetchImpl: async () => {
        called = true;
        return new Response("{}", { status: 200 });
      },
    });
    assert.equal(called, false);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /not allowed|localhost/i);
  });

  it("cancels unconsumed HTTP response bodies on non-OK chat and all /api/tags probes", async () => {
    let chatCancelled = false;
    const chatRes = await runOllamaConductor("hello", {
      fetchImpl: async () =>
        ({
          ok: false,
          status: 502,
          body: {
            cancel: async () => {
              chatCancelled = true;
            },
          },
        }) as unknown as Response,
    });
    assert.equal(chatRes.ok, false);
    assert.equal(chatCancelled, true);

    let okProbeCancelled = false;
    const okProbe = await probeOllamaConductor({
      fetchImpl: async () =>
        ({
          ok: true,
          status: 200,
          body: {
            cancel: async () => {
              okProbeCancelled = true;
            },
          },
        }) as unknown as Response,
    });
    assert.equal(okProbe.ok, true);
    assert.equal(okProbeCancelled, true);

    let errProbeCancelled = false;
    const errProbe = await probeOllamaConductor({
      fetchImpl: async () =>
        ({
          ok: false,
          status: 503,
          body: {
            cancel: async () => {
              errProbeCancelled = true;
            },
          },
        }) as unknown as Response,
    });
    assert.equal(errProbe.ok, false);
    assert.equal(errProbeCancelled, true);
  });
});
