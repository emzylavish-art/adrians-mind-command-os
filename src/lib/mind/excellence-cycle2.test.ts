import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { oauthCallbackHtml } from "./connectors/oauth-callback-html.ts";
import { handleScheduleTick } from "./schedule-tick.server.ts";

describe("Excellence Cycle 2 security & reliability hardening", () => {
  it("EX-01: OAuth callback HTML emits cache-control: no-store, pragma: no-cache, nosniff, and escapes XSS payloads", async () => {
    const res = oauthCallbackHtml({
      connector: "notion",
      message: `<script>alert("x")</script>`,
      ok: false,
    });
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("pragma"), "no-cache");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    const html = await res.text();
    assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
    assert.ok(!html.includes(`<script>alert("x")</script>`));
  });

  it("EX-02: outbound server fetch() calls enforce bounded AbortSignal timeouts", () => {
    const targets = [
      "src/lib/app-data/client.server.ts",
      "src/lib/auth/gate-identity.server.ts",
      "src/lib/mind/adrian-pc.server.ts",
      "src/lib/mind/nuance-live.server.ts",
      "src/lib/mind/research-service.server.ts",
    ];
    for (const file of targets) {
      const content = readFileSync(file, "utf8");
      assert.ok(content.includes("AbortSignal.timeout("), `${file} must bound outbound fetch() with AbortSignal.timeout()`);
    }
    assert.ok(
      readFileSync("src/lib/mind/research-service.server.ts", "utf8").includes("AbortSignal.any("),
      "research-service must preserve caller abort signals via AbortSignal.any()",
    );
  });

  it("EX-03: pairing action API route fails closed on unknown non-empty ?op= while preserving default sign", () => {
    const route = readFileSync("src/routes/api/mind/pairing/action.ts", "utf8");
    assert.ok(route.includes(`if (!op || op === "sign") return handleSignAction(request);`));
    assert.ok(route.includes("Unknown pairing action."));
    assert.ok(route.includes("status: 400"));
    assert.ok(route.includes(`"x-content-type-options": "nosniff"`));
    assert.ok(route.includes(`"cache-control": "no-store"`));
  });

  it("EX-04: schedule-tick and agent-run return nosniff alongside cache-control: no-store", async () => {
    const tickRes = await handleScheduleTick(
      new Request("https://example.test/api/mind/schedules/tick", { method: "DELETE" }),
      { token: "x".repeat(40) },
    );
    assert.equal(tickRes.status, 405);
    assert.equal(tickRes.headers.get("cache-control"), "no-store");
    assert.equal(tickRes.headers.get("x-content-type-options"), "nosniff");

    const agentSrc = readFileSync("src/lib/mind/agent-run.server.ts", "utf8");
    assert.ok(agentSrc.includes(`"x-content-type-options": "nosniff"`));
  });
});
