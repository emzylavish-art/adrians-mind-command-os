import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isLoopbackHostname,
  MAX_OLLAMA_BASE_URL_CHARS,
  MAX_OLLAMA_ENV_FLAG_CHARS,
  MAX_OLLAMA_HOSTNAME_CHARS,
  ollamaAllowRemoteFromEnv,
  resolveSafeOllamaBase,
} from "./ollama-host.ts";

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

  it("handles null options, trailing CRLF/control chars, non-boolean allowRemote, and throwing env getters (cycle 667)", () => {
    const nullOpts = resolveSafeOllamaBase("http://127.0.0.1:11434", null);
    assert.equal(nullOpts.ok, true);
    if (nullOpts.ok) assert.equal(nullOpts.base, "http://127.0.0.1:11434");

    assert.equal(resolveSafeOllamaBase("http://127.0.0.1:11434\r\n").ok, false);
    assert.equal(resolveSafeOllamaBase("\nhttp://127.0.0.1:11434").ok, false);
    assert.equal(resolveSafeOllamaBase(undefined, { fallback: "http://127.0.0.1:11434\r\n" }).ok, false);
    assert.equal(
      resolveSafeOllamaBase("http://10.0.0.5:11434", { allowRemote: "false" as unknown as boolean }).ok,
      false,
    );

    const hostileEnv = {} as Record<string, string | undefined>;
    Object.defineProperty(hostileEnv, "MIND_OLLAMA_ALLOW_REMOTE", {
      get() {
        throw new Error("boom");
      },
    });
    assert.equal(ollamaAllowRemoteFromEnv(hostileEnv), false);
  });

  it("single-reads hostile/flipping options getters and freezes result snapshots (cycle 705)", () => {
    let fallbackReads = 0;
    const flippingOpts = {} as { allowRemote?: boolean; fallback?: string };
    Object.defineProperty(flippingOpts, "fallback", {
      get() {
        fallbackReads += 1;
        return fallbackReads === 1 ? "http://127.0.0.1:11434" : "http://evil.example:11434";
      },
    });
    Object.defineProperty(flippingOpts, "allowRemote", {
      get() {
        throw new Error("hostile allowRemote getter");
      },
    });
    const okRes = resolveSafeOllamaBase(undefined, flippingOpts);
    assert.equal(okRes.ok, true);
    assert.equal(fallbackReads, 1);
    assert.equal(Object.isFrozen(okRes), true);
    if (okRes.ok) assert.equal(okRes.base, "http://127.0.0.1:11434");

    const errRes = resolveSafeOllamaBase("http://10.0.0.5:11434", flippingOpts);
    assert.equal(errRes.ok, false);
    assert.equal(Object.isFrozen(errRes), true);
  });

  it("bounds oversized hostnames, base URLs, fallbacks, and env flags (cycle 758)", () => {
    assert.equal(isLoopbackHostname(" ".repeat(MAX_OLLAMA_HOSTNAME_CHARS + 1) + "localhost"), false);

    const hugeUrl = "http://127.0.0.1:11434/" + "a".repeat(MAX_OLLAMA_BASE_URL_CHARS);
    const rejectedRaw = resolveSafeOllamaBase(hugeUrl);
    assert.equal(rejectedRaw.ok, false);
    assert.equal(Object.isFrozen(rejectedRaw), true);

    const rejectedFallback = resolveSafeOllamaBase(undefined, { fallback: hugeUrl });
    assert.equal(rejectedFallback.ok, false);
    assert.equal(Object.isFrozen(rejectedFallback), true);

    const hugeEnv = { MIND_OLLAMA_ALLOW_REMOTE: " ".repeat(MAX_OLLAMA_ENV_FLAG_CHARS + 1) + "true" };
    assert.equal(ollamaAllowRemoteFromEnv(hugeEnv), false);
  });

  it("rejects array options and array env maps with attached properties (cycle 769)", () => {
    const arrayOpts = [] as unknown as { allowRemote?: boolean; fallback?: string };
    (arrayOpts as unknown as Record<string, unknown>).allowRemote = true;
    (arrayOpts as unknown as Record<string, unknown>).fallback = "http://10.0.0.5:11434";
    const remoteRes = resolveSafeOllamaBase("http://10.0.0.5:11434", arrayOpts);
    assert.equal(remoteRes.ok, false);
    assert.equal(Object.isFrozen(remoteRes), true);

    const fallbackRes = resolveSafeOllamaBase(undefined, arrayOpts);
    assert.equal(fallbackRes.ok, true);
    if (fallbackRes.ok) assert.equal(fallbackRes.base, "http://127.0.0.1:11434");

    const arrayEnv = [] as unknown as Record<string, string | undefined>;
    (arrayEnv as unknown as Record<string, unknown>).MIND_OLLAMA_ALLOW_REMOTE = "true";
    assert.equal(ollamaAllowRemoteFromEnv(arrayEnv), false);
  });
});
