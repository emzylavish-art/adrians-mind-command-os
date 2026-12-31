import test from "node:test";
import assert from "node:assert/strict";
import { routeChatTurnViaGateway, chatGatewayPrompt } from "./chat-gateway-route.ts";

const base = { url: "http://localhost/api/mind/turn", signal: new AbortController().signal, onDelta: () => {} };
const on = { "x-mind-chat-gateway": "1" };

test("chat gateway: no opt-in header means no gateway call", async () => {
  let called = false;
  const fetchImpl = (async () => { called = true; return new Response("{}"); }) as typeof fetch;
  const result = await routeChatTurnViaGateway({ ...base, body: { text: "hi" }, headers: {}, fetchImpl });
  assert.equal(result, null);
  assert.equal(called, false);
});

test("chat gateway: success returns the router record as the badge provider and model", async () => {
  let seen = "";
  const fetchImpl = (async (url: string | URL | Request) => {
    seen = String(url);
    return new Response(JSON.stringify({ ok: true, text: "answer", record: { category: "code", provider: "groq", model: "openai/gpt-oss-120b" }, badge: { fellBack: true } }), { status: 200 });
  }) as typeof fetch;
  let delta = "";
  const result = await routeChatTurnViaGateway({ ...base, body: { text: "fix the bug in my react code", history: [] }, headers: on, fetchImpl, onDelta: (t) => { delta += t; } });
  assert.ok(seen.endsWith("/api/mind/gateway-router"));
  assert.ok(result && result.ok);
  assert.equal(result.text, "answer");
  assert.equal(result.provider, "Auto · code");
  assert.equal(result.model, "groq/openai/gpt-oss-120b (fallback)");
  assert.equal([result.provider, result.model].join(" · "), "Auto · code · groq/openai/gpt-oss-120b (fallback)");
  assert.equal(delta, "answer");
});

test("chat gateway: router failure falls back to the existing turn path", async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({ ok: false }), { status: 502 })) as typeof fetch;
  assert.equal(await routeChatTurnViaGateway({ ...base, body: { text: "test", history: [] }, headers: on, fetchImpl }), null);
});

test("chat gateway: network error falls back to the existing turn path", async () => {
  const fetchImpl = (async () => { throw new Error("network"); }) as typeof fetch;
  assert.equal(await routeChatTurnViaGateway({ ...base, body: { text: "test", history: [] }, headers: on, fetchImpl }), null);
});

test("chat gateway: orchestrator turns keep the existing path", async () => {
  let called = false;
  const fetchImpl = (async () => { called = true; return new Response("{}"); }) as typeof fetch;
  assert.equal(await routeChatTurnViaGateway({ ...base, body: { text: "hi", composerMode: "orchestrator" }, headers: on, fetchImpl }), null);
  assert.equal(called, false);
});

test("chat gateway: prompt carries recent history and stays within the router limit", () => {
  const prompt = chatGatewayPrompt({ text: "and then?", history: [{ role: "user", content: "hello" }, { role: "assistant", content: "hi there" }] });
  assert.equal(prompt, "User: hello\nAssistant: hi there\nUser: and then?\nAssistant:");
  const long = chatGatewayPrompt({ text: "x", history: Array.from({ length: 12 }, () => ({ role: "user", content: "y".repeat(3000) })) });
  assert.ok(long && long.length <= 20000);
});
