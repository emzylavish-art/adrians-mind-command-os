import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { handleAuthPopupRequest } from "../auth/popup.server.ts";

describe("Cycle 3 API defense-in-depth response headers", () => {
  it("pairing responses are no-store and nosniff", () => {
    const src = readFileSync("src/lib/mind/pairing/pairing.server.ts", "utf8");
    assert.ok(src.includes('"cache-control": "no-store"'));
    assert.ok(src.includes('"x-content-type-options": "nosniff"'));
  });

  it("popup token HTML and error responses are no-store, no-cache, nosniff, and no-referrer", async () => {
    const bad = await handleAuthPopupRequest(
      new Request("https://example.test/auth/popup?transactionId=not-a-uuid"),
    );
    assert.equal(bad.status, 400);
    assert.equal(bad.headers.get("cache-control"), "no-store");
    assert.equal(bad.headers.get("x-content-type-options"), "nosniff");

    const uuid = "11111111-2222-3333-4444-555555555555";
    const done = await handleAuthPopupRequest(
      new Request(`https://example.test/auth/popup?done=1&transactionId=${uuid}`, {
        headers: { cookie: "session_tok=test-only-value" },
      }),
      {
        sessionTokenCookie: "session_tok",
        start: async () => new Response(null, { status: 302 }),
      },
    );
    assert.equal(done.status, 200);
    assert.equal(done.headers.get("cache-control"), "no-store");
    assert.equal(done.headers.get("pragma"), "no-cache");
    assert.equal(done.headers.get("x-content-type-options"), "nosniff");
    assert.equal(done.headers.get("referrer-policy"), "no-referrer");
  });

  it("all 13 delegated authenticated handlers emit no-store and nosniff", () => {
    const handlers = [
      "src/lib/auth/session-http.ts",
      "src/lib/mind/github-repository-watch.http.server.ts",
      "src/lib/mind/kimi/files.server.ts",
      "src/lib/mind/kimi/ide.server.ts",
      "src/lib/mind/kimi/phase4.server.ts",
      "src/lib/mind/kimi/hosted/browser-route.server.ts",
      "src/lib/mind/kimi/hosted/runtime.server.ts",
      "src/lib/mind/media/cloud/http.ts",
      "src/lib/mind/media/storage/http.ts",
      "src/lib/mind/media/imagine-http.ts",
      "src/lib/mind/research-http.server.ts",
      "src/lib/mind/resource-http.server.ts",
      "src/lib/mind/turn.server.ts",
    ];
    for (const file of handlers) {
      const src = readFileSync(file, "utf8");
      assert.ok(src.includes("no-store"), `${file} must set cache-control: no-store`);
      assert.ok(src.includes("nosniff"), `${file} must set x-content-type-options: nosniff`);
    }
    const turn = readFileSync("src/lib/mind/turn.server.ts", "utf8");
    const sseResponses = turn.match(/"content-type":\s*"text\/event-stream"/g) ?? [];
    const nosniffMatches = turn.match(/"x-content-type-options":\s*"nosniff"/g) ?? [];
    assert.equal(sseResponses.length, 5, "expected 5 SSE response branches in turn.server.ts");
    assert.ok(nosniffMatches.length >= sseResponses.length + 1, "every JSON and SSE branch in turn.server.ts must include nosniff");
    const imagine = readFileSync("src/lib/mind/media/imagine-http.ts", "utf8");
    assert.equal(imagine.split('"x-content-type-options": "nosniff"').length - 1, 2, "image/video JSON and binary video responses must both be nosniff");
  });

  it("retains Fetch Metadata CSRF checks on media and turn handlers", () => {
    const guarded = [
      "src/lib/mind/media/cloud/http.ts",
      "src/lib/mind/media/storage/http.ts",
      "src/lib/mind/media/imagine-http.ts",
      "src/lib/mind/turn.server.ts",
    ];
    for (const file of guarded) {
      assert.ok(readFileSync(file, "utf8").includes("decideFetchSite"), `${file} must retain the Fetch Metadata request guard`);
    }
  });

  it("additional JSON/SSE handler hardening emits nosniff", () => {
    const handlers = [
      ["src/lib/mind/kimi/account-workspace.ts", 1],
      ["src/lib/mind/kimi/acp.server.ts", 2],
      ["src/lib/mind/kimi/hosted-files.server.ts", 1],
      ["src/lib/mind/kimi/managed-inference.server.ts", 1],
      ["src/lib/mind/limits.ts", 1],
      ["src/lib/mind/mcp/builtin-server.ts", 1],
      ["src/lib/mind/relay.ts", 1],
      ["src/lib/mind/provider-response.ts", 2],
      ["src/lib/mind/turn-recovery.ts", 1],
      ["src/lib/mind/voice/call.server.ts", 1],
      ["src/lib/mind/voice/http.server.ts", 1],
      ["src/lib/mind/kimi/hosted/coding-search-bridge.server.ts", 3],
    ] as const;
    for (const [file, expected] of handlers) {
      const src = readFileSync(file, "utf8");
      assert.ok(src.includes("no-store"), `${file} must remain non-cacheable`);
      const count = src.match(/"x-content-type-options":\s*"nosniff"/g)?.length ?? 0;
      assert.equal(count, expected, `${file} should mark every expected response nosniff`);
    }
  });
});
