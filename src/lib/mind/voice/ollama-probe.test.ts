import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { probeOllama } from "./ollama-probe.ts";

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
});
