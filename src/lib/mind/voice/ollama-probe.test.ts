import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { probeOllama } from "./ollama-probe.ts";
import { MAX_OLLAMA_BASE_URL_CHARS } from "./ollama-host.ts";

describe("probeOllama", () => {
  it("returns a clear hint when fetch fails", async () => {
    const result = await probeOllama({
      baseUrl: "http://127.0.0.1:11434",
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.hint, "Ollama not reachable");
      assert.match(result.error, /Orchestrator needs Ollama/);
      assert.match(result.error, /11434/);
    }
  });

  it("returns ok on a 200 tags response and normalizes invalid timeoutMs", async () => {
    const result = await probeOllama({
      timeoutMs: Number.NaN,
      fetchImpl: async () => new Response(JSON.stringify({ models: [] }), { status: 200 }),
    });
    assert.equal(result.ok, true);
  });

  it("rejects remote or malformed baseUrl before calling fetch (SSRF guard)", async () => {
    let called = false;
    const fetchImpl: typeof fetch = async () => {
      called = true;
      return new Response("{}", { status: 200 });
    };
    const remote = await probeOllama({ baseUrl: "http://169.254.169.254/", fetchImpl });
    assert.equal(remote.ok, false);
    assert.equal(called, false);
    if (!remote.ok) {
      assert.equal(remote.hint, "Ollama host not allowed");
      assert.match(remote.error, /not allowed|localhost/i);
    }

    const badScheme = await probeOllama({ baseUrl: "file:///etc/passwd", fetchImpl });
    assert.equal(badScheme.ok, false);
    assert.equal(called, false);

    const allowedRemote = await probeOllama({
      baseUrl: "http://10.0.0.5:11434/extra/path",
      allowRemote: true,
      fetchImpl: async (url) => {
        assert.equal(url, "http://10.0.0.5:11434/api/tags");
        return new Response("{}", { status: 200 });
      },
    });
    assert.equal(allowedRemote.ok, true);
    if (allowedRemote.ok) assert.equal(allowedRemote.baseUrl, "http://10.0.0.5:11434");

    // Rejected URLs with credentials or control chars must not echo secrets or controls in baseUrl
    const withCreds = await probeOllama({ baseUrl: "http://user:s3cr3t@127.0.0.1:11434", fetchImpl });
    assert.equal(withCreds.ok, false);
    if (!withCreds.ok) {
      assert.equal(withCreds.baseUrl.includes("s3cr3t"), false);
      assert.equal(withCreds.baseUrl, "http://127.0.0.1:11434");
    }
    const withCtrl = await probeOllama({ baseUrl: "http://127.0.0.1:11434\u0007\u202E", fetchImpl });
    assert.equal(withCtrl.ok, false);
    if (!withCtrl.ok) {
      assert.equal(withCtrl.baseUrl, "http://127.0.0.1:11434");
    }
  });

  it("cancels unconsumed /api/tags response bodies on both OK and non-OK responses", async () => {
    let okCancelled = false;
    const okRes = await probeOllama({
      fetchImpl: async () =>
        ({
          ok: true,
          status: 200,
          body: {
            cancel: async () => {
              okCancelled = true;
            },
          },
        }) as unknown as Response,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okCancelled, true);

    let errCancelled = false;
    const errRes = await probeOllama({
      fetchImpl: async () =>
        ({
          ok: false,
          status: 500,
          body: {
            cancel: async () => {
              errCancelled = true;
            },
          },
        }) as unknown as Response,
    });
    assert.equal(errRes.ok, false);
    assert.equal(errCancelled, true);
  });

  it("guards non-object options, non-function fetchImpl, nullish response, and throwing body.cancel", async () => {
    const badFetch = await probeOllama({ fetchImpl: "nope" as unknown as typeof fetch });
    assert.equal(badFetch.ok, false);
    if (!badFetch.ok) assert.equal(badFetch.hint, "Fetch unavailable");

    const nullResp = await probeOllama({
      fetchImpl: (async () => null as unknown as Response) as typeof fetch,
    });
    assert.equal(nullResp.ok, false);
    if (!nullResp.ok) assert.equal(nullResp.hint, "Ollama not reachable");

    const throwingCancelOk = await probeOllama({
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
    assert.equal(throwingCancelOk.ok, true);
  });

  it("single-reads hostile/flipping options & response getters and freezes result snapshots (cycle 705)", async () => {
    let baseReads = 0;
    const hostileOpts = {} as Parameters<typeof probeOllama>[0];
    Object.defineProperty(hostileOpts, "baseUrl", {
      get() {
        baseReads += 1;
        return baseReads === 1 ? "http://10.0.0.9:11434" : "http://127.0.0.1:11434";
      },
    });
    const rejected = await probeOllama(hostileOpts);
    assert.equal(rejected.ok, false);
    assert.equal(baseReads, 1);
    assert.equal(Object.isFrozen(rejected), true);

    let bodyReads = 0;
    const hostileResp = {} as Response;
    Object.defineProperty(hostileResp, "ok", {
      get() {
        throw new Error("hostile ok getter");
      },
    });
    Object.defineProperty(hostileResp, "body", {
      get() {
        bodyReads += 1;
        return { cancel: () => Promise.resolve() };
      },
    });
    const failRes = await probeOllama({
      fetchImpl: (async () => hostileResp) as typeof fetch,
    });
    assert.equal(failRes.ok, false);
    assert.equal(bodyReads, 1);
    assert.equal(Object.isFrozen(failRes), true);

    const okRes = await probeOllama({
      fetchImpl: (async () => ({ ok: true, status: 200 }) as unknown as Response) as typeof fetch,
    });
    assert.equal(okRes.ok, true);
    assert.equal(Object.isFrozen(okRes), true);
  });

  it("bounds oversized rejected baseUrl in display output without leaking credentials (cycle 758)", async () => {
    const hugeRejected = "http://secret:token@10.0.0.9:11434/" + "z".repeat(MAX_OLLAMA_BASE_URL_CHARS);
    const res = await probeOllama({ baseUrl: hugeRejected });
    assert.equal(res.ok, false);
    assert.equal(Object.isFrozen(res), true);
    assert.equal(res.baseUrl, "http://127.0.0.1:11434");
  });

  it("rejects array options/env/response and enforces strict boolean allowRemote (cycle 769)", async () => {
    const arrayOpts = [] as unknown as Parameters<typeof probeOllama>[0];
    (arrayOpts as unknown as Record<string, unknown>).allowRemote = true;
    (arrayOpts as unknown as Record<string, unknown>).baseUrl = "http://10.0.0.9:11434";
    (arrayOpts as unknown as Record<string, unknown>).fetchImpl = async () => ({ ok: true, status: 200 });
    const fromArrayOpts = await probeOllama(arrayOpts);
    assert.equal(fromArrayOpts.baseUrl, "http://127.0.0.1:11434");

    const arrayResp = [] as unknown as Response;
    (arrayResp as unknown as Record<string, unknown>).ok = true;
    const fromArrayResp = await probeOllama({
      fetchImpl: (async () => arrayResp) as typeof fetch,
    });
    assert.equal(fromArrayResp.ok, false);
    assert.equal(Object.isFrozen(fromArrayResp), true);

    // Non-boolean allowRemote should fall back to env instead of forcing false
    let fetchedUrl = "";
    const envRemoteRes = await probeOllama({
      baseUrl: "http://10.0.0.9:11434",
      allowRemote: "yes" as unknown as boolean,
      env: { MIND_OLLAMA_ALLOW_REMOTE: "1" },
      fetchImpl: (async (url: string | URL | Request) => {
        fetchedUrl = String(url);
        return { ok: true, status: 200 } as unknown as Response;
      }) as typeof fetch,
    });
    assert.equal(envRemoteRes.ok, true);
    assert.equal(fetchedUrl, "http://10.0.0.9:11434/api/tags");

    // Array env with attached MIND_OLLAMA_ALLOW_REMOTE must not enable remote hosts
    const arrayEnv = [] as unknown as Record<string, string | undefined>;
    (arrayEnv as unknown as Record<string, unknown>).MIND_OLLAMA_ALLOW_REMOTE = "1";
    const fromArrayEnv = await probeOllama({
      baseUrl: "http://10.0.0.9:11434",
      env: arrayEnv,
      fetchImpl: (async () => ({ ok: true, status: 200 }) as unknown as Response) as typeof fetch,
    });
    assert.equal(fromArrayEnv.ok, false);
  });
});
