import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isLoopbackHostname, ollamaAllowRemoteFromEnv, resolveSafeOllamaBase } from "./ollama-host.ts";

describe("ollama host SSRF guard", () => {
  it("accepts loopback defaults and rejects remote hosts by default", () => {
    assert.equal(isLoopbackHostname("127.0.0.1"), true);
    assert.equal(isLoopbackHostname("localhost"), true);
    assert.equal(isLoopbackHostname("[::1]"), true);
    assert.equal(isLoopbackHostname("evil.example"), false);
    assert.equal(isLoopbackHostname(null as unknown as string), false);
    const ok = resolveSafeOllamaBase("http://127.0.0.1:11434");
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.base, "http://127.0.0.1:11434");
    const bad = resolveSafeOllamaBase("http://169.254.169.254/");
    assert.equal(bad.ok, false);
    const meta = resolveSafeOllamaBase("https://api.x.ai/v1");
    assert.equal(meta.ok, false);
  });

  it("allows remote only when explicitly opted in", () => {
    const remote = resolveSafeOllamaBase("http://10.0.0.5:11434", { allowRemote: true });
    assert.equal(remote.ok, true);
    if (remote.ok) assert.equal(remote.base, "http://10.0.0.5:11434");
  });

  it("rejects credentials, control characters, non-http schemes, and non-string inputs", () => {
    assert.equal(resolveSafeOllamaBase("http://user:pass@127.0.0.1:11434").ok, false);
    assert.equal(resolveSafeOllamaBase("http://127.0.0.1\r\n:11434").ok, false);
    assert.equal(resolveSafeOllamaBase("http://127.0.0.1:11434\u0000").ok, false);
    assert.equal(resolveSafeOllamaBase("file:///etc/passwd").ok, false);
    assert.equal(resolveSafeOllamaBase(12345 as unknown as string).ok, false);
    const blank = resolveSafeOllamaBase("   ");
    assert.equal(blank.ok, true);
    if (blank.ok) assert.equal(blank.base, "http://127.0.0.1:11434");
  });

  it("handles missing or non-string env values safely in ollamaAllowRemoteFromEnv", () => {
    assert.equal(ollamaAllowRemoteFromEnv({}), false);
    assert.equal(ollamaAllowRemoteFromEnv(null as unknown as Record<string, string>), false);
    assert.equal(ollamaAllowRemoteFromEnv({ MIND_OLLAMA_ALLOW_REMOTE: 1 as unknown as string }), false);
    assert.equal(ollamaAllowRemoteFromEnv({ MIND_OLLAMA_ALLOW_REMOTE: " TRUE " }), true);
    assert.equal(ollamaAllowRemoteFromEnv({ MIND_OLLAMA_ALLOW_REMOTE: "yes" }), true);
  });
});
