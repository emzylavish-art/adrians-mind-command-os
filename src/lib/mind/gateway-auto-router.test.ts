import { test } from "node:test";
import assert from "node:assert/strict";
import { 
  routeGatewayRequest, 
  recentGatewayRoutes, 
  badgeFromRouteRecord 
} from "./gateway-auto-router.server.ts";
import { classifyGatewayRequest } from "./gateway-auto-router.ts";

test("gateway router classification", async (t) => {
  await t.test("reasoning vs sql preference", () => {
    const res = classifyGatewayRequest({ text: "Compare trade-offs of SQL vs NoSQL" });
    assert.strictEqual(res.category, "reasoning");
  });

  await t.test("code signals", () => {
    assert.strictEqual(classifyGatewayRequest({ text: "fix the bug in my react app" }).category, "code");
    assert.strictEqual(classifyGatewayRequest({ text: "implement this algorithm in typescript" }).category, "code");
  });
});

test("gateway router server logic", async (t) => {
  const fakeEnv = { "GEMINI_API_KEY": "gemini-secret-123", "GROQ_API_KEY": "groq-secret-456", "OPENROUTER_API_KEY": "or-secret-789", "NVIDIA_API_KEY": "nv-secret-000" };

  await t.test("preserves :free suffix in model name", async () => {
    const fetchImpl = async (url: string, opts: any) => {
      const body = JSON.parse(opts.body);
      assert.ok(body.model.includes(":free") || body.model.includes("latest"));
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "ok" } }] }) } as any;
    };
    await routeGatewayRequest({ text: "hello" }, { fetchImpl: fetchImpl as any, env: fakeEnv });
  });

  await t.test("fallback on 500 and timeout", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      if (calls === 1) return { ok: false, status: 500 } as any;
      if (calls === 2) {
        const err = new Error("timeout");
        err.name = "AbortError";
        throw err;
      }
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "recovered" } }] }) } as any;
    };

    const { record } = await routeGatewayRequest({ text: "chat" }, { fetchImpl, env: fakeEnv });
    assert.strictEqual(record.attempts[0].status, "http_500");
    assert.strictEqual(record.attempts[1].status, "timeout");
    assert.strictEqual(record.attempts[2].status, "success");
    assert.ok(badgeFromRouteRecord(record).fellBack);
  });

  await t.test("ring buffer capacity", async () => {
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "ok" } }] }) }) as any;
    for (let i = 0; i < 60; i++) {
      await routeGatewayRequest({ text: "test" }, { fetchImpl, env: fakeEnv });
    }
    assert.ok(recentGatewayRoutes().length <= 50);
  });
});
