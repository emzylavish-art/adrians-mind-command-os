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
  });
});
