import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_OLLAMA_BASE, OLLAMA_UNREACHABLE, ollamaUnreachableMessage, probeOllamaConductor, runOllamaConductor,
  MAX_OLLAMA_MODEL_CHARS,
  MAX_OLLAMA_REPLY_CHARS,
} from "./ollama-conductor.ts";
import { MAX_OLLAMA_BASE_URL_CHARS } from "./ollama-host.ts";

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

  it("guards nullish config, non-function fetchImpl, nullish responses, throwing body.cancel, and strips credentials in unreachable message", async () => {
    const msg = ollamaUnreachableMessage("http://user:s3cr3t@127.0.0.1:11434/");
    assert.equal(msg.includes("s3cr3t"), false);
    assert.equal(msg.includes("http://127.0.0.1:11434"), true);

    const nullCfgRun = await runOllamaConductor("", null as unknown as Parameters<typeof runOllamaConductor>[1]);
    assert.equal(nullCfgRun.ok, false);
    if (!nullCfgRun.ok) assert.equal(nullCfgRun.unreachable, false);

    const badFetchRun = await runOllamaConductor("hi", { fetchImpl: "nope" as unknown as typeof fetch });
    assert.equal(badFetchRun.ok, false);
    if (!badFetchRun.ok) assert.equal(badFetchRun.unreachable, false);

    const badFetchProbe = await probeOllamaConductor({ fetchImpl: "nope" as unknown as typeof fetch });
    assert.equal(badFetchProbe.ok, false);
    if (!badFetchProbe.ok) assert.equal(badFetchProbe.unreachable, false);

    const nullRespRun = await runOllamaConductor("hi", {
      fetchImpl: (async () => null as unknown as Response) as typeof fetch,
    });
    assert.equal(nullRespRun.ok, false);
    if (!nullRespRun.ok) assert.equal(nullRespRun.unreachable, true);

    const throwingCancelProbe = await probeOllamaConductor({
      fetchImpl: (async () =>
        ({
          ok: true,
          status: 200,
          body: {
            cancel: () => {
              throw new Error("sync cancel boom");
            },
          },
        }) as unknown as Response) as typeof fetch,
    });
    assert.equal(throwingCancelProbe.ok, true);
  });

  it("single-reads hostile/flipping config, response & payload getters and freezes result snapshots (cycle 705)", async () => {
    let modelReads = 0;
    let bodyReads = 0;
    const payload = {};
    Object.defineProperty(payload, "message", {
      get() {
        return { content: "Short spoken answer." };
      },
    });
    Object.defineProperty(payload, "model", {
      get() {
        modelReads += 1;
        return modelReads === 1 ? "llama3.2:latest" : "tampered-model";
      },
    });
    const okRes = await runOllamaConductor("hello", {
      fetchImpl: (async () =>
        ({
          ok: true,
          status: 200,
          json: async () => payload,
        }) as unknown as Response) as typeof fetch,
    });
    assert.equal(okRes.ok, true);
    assert.equal(modelReads, 1);
    assert.equal(Object.isFrozen(okRes), true);
    if (okRes.ok) assert.equal(okRes.model, "llama3.2:latest");

    const hostileResp = {} as Response;
    Object.defineProperty(hostileResp, "ok", {
      get() {
        throw new Error("hostile ok getter");
      },
    });
    Object.defineProperty(hostileResp, "body", {
      get() {
        bodyReads += 1;
        return {
          cancel() {
            return Promise.resolve();
          },
        };
      },
    });
    const errRes = await runOllamaConductor("hello", {
      fetchImpl: (async () => hostileResp) as typeof fetch,
    });
    assert.equal(errRes.ok, false);
    assert.equal(bodyReads, 1);
    assert.equal(Object.isFrozen(errRes), true);

    const probeOk = await probeOllamaConductor({
      fetchImpl: (async () => ({ ok: true, status: 200 }) as unknown as Response) as typeof fetch,
    });
    assert.equal(probeOk.ok, true);
    assert.equal(Object.isFrozen(probeOk), true);
  });

  it("bounds oversized baseUrl, model, reply content, and normalizes invalid HTTP status codes (cycle 758)", async () => {
    const hugeBase = "http://user:pass@127.0.0.1:11434/" + "x".repeat(MAX_OLLAMA_BASE_URL_CHARS);
    const msg = ollamaUnreachableMessage(hugeBase);
    assert.equal(msg.includes("http://127.0.0.1:11434"), true);
    assert.equal(msg.includes("user:pass"), false);
    assert.equal(msg.length < 256, true);

    const oversizedModel = "m".repeat(MAX_OLLAMA_MODEL_CHARS + 1);
    const oversizedReply = "a".repeat(MAX_OLLAMA_REPLY_CHARS - 1) + "😀" + "b".repeat(100);
    let sentBody = "";
    const okRes = await runOllamaConductor("hello", {
      model: oversizedModel,
      fetchImpl: (async (_url, init) => {
        sentBody = String(init?.body ?? "");
        return {
          ok: true,
          status: 200,
          json: async () => ({
            model: oversizedModel,
            message: { content: oversizedReply },
          }),
        } as unknown as Response;
      }) as typeof fetch,
    });
    assert.equal(okRes.ok, true);
    assert.equal(Object.isFrozen(okRes), true);
    assert.equal(JSON.parse(sentBody).model, "llama3.2");
    if (okRes.ok) {
      assert.equal(okRes.model, "llama3.2");
      assert.equal(okRes.text.length, MAX_OLLAMA_REPLY_CHARS - 1);
      assert.equal(okRes.text.endsWith("\uD83D"), false);
    }

    const badStatusRes = await runOllamaConductor("hello", {
      fetchImpl: (async () =>
        ({
          ok: false,
          status: 503.7,
        }) as unknown as Response) as typeof fetch,
    });
    assert.equal(badStatusRes.ok, false);
    if (!badStatusRes.ok) {
      assert.equal(badStatusRes.error.includes("Ollama returned 0 at"), true);
      assert.equal(badStatusRes.unreachable, true);
    }
  });

  it("rejects array config/env/response and enforces strict boolean allowRemote (cycle 769)", async () => {
    const arrayResp = [] as unknown as Response;
    (arrayResp as unknown as Record<string, unknown>).ok = true;
    (arrayResp as unknown as Record<string, unknown>).json = async () => ({
      message: { content: "should not run" },
    });
    const chatArrayResp = await runOllamaConductor("hello", {
      fetchImpl: (async () => arrayResp) as typeof fetch,
    });
    assert.equal(chatArrayResp.ok, false);
    assert.equal(Object.isFrozen(chatArrayResp), true);

    const probeArrayResp = await probeOllamaConductor({
      fetchImpl: (async () => arrayResp) as typeof fetch,
    });
    assert.equal(probeArrayResp.ok, false);
    assert.equal(Object.isFrozen(probeArrayResp), true);

    // Non-boolean allowRemote falls back to env rather than silently overriding
    let probeUrl = "";
    const envFallbackProbe = await probeOllamaConductor({
      baseUrl: "http://10.0.0.8:11434",
      allowRemote: "1" as unknown as boolean,
      env: { MIND_OLLAMA_ALLOW_REMOTE: "true" },
      fetchImpl: (async (url: string | URL | Request) => {
        probeUrl = String(url);
        return { ok: true, status: 200 } as unknown as Response;
      }) as typeof fetch,
    });
    assert.equal(envFallbackProbe.ok, true);
    assert.equal(probeUrl, "http://10.0.0.8:11434/api/tags");

    // Array env with attached MIND_OLLAMA_ALLOW_REMOTE must not allow remote hosts
    const arrayEnv = [] as unknown as Record<string, string | undefined>;
    (arrayEnv as unknown as Record<string, unknown>).MIND_OLLAMA_ALLOW_REMOTE = "true";
    const blockedArrayEnv = await runOllamaConductor("hello", {
      baseUrl: "http://10.0.0.8:11434",
      env: arrayEnv,
      fetchImpl: (async () => ({ ok: true, status: 200 }) as unknown as Response) as typeof fetch,
    });
    assert.equal(blockedArrayEnv.ok, false);

    // Array config with attached allowRemote/baseUrl must be ignored
    const arrayCfg = [] as unknown as Parameters<typeof probeOllamaConductor>[0];
    (arrayCfg as unknown as Record<string, unknown>).allowRemote = true;
    (arrayCfg as unknown as Record<string, unknown>).baseUrl = "http://10.0.0.8:11434";
    (arrayCfg as unknown as Record<string, unknown>).signal = { aborted: true };
    const fromArrayCfg = await probeOllamaConductor(arrayCfg);
    assert.equal(Object.isFrozen(fromArrayCfg), true);
  });
});
