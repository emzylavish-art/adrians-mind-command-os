import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { trackUsageResponse } from "./usage-ledger.server.ts";
import { consumeMindTurn } from "./live-turn.ts";
import { assembleTurn } from "./prompt.ts";
import * as turnGateway from "./turn-gateway.server.ts";
import * as memorySignal from "./memory/signal.ts";
import { pullMindEvents } from "./stream.ts";

const src = readFileSync(new URL("./turn.server.ts", import.meta.url), "utf8");
const start = "// Opt-in Chat turns use the gateway auto-router inside the existing server pipeline.";
const end = "  const earlyLogic = resolveRequestedRoute(";
const extracted = src.slice(src.indexOf(start), src.indexOf(end))
  .replace('await import("./turn-gateway.server.ts")', "turnGateway")
  .replace('await import("./memory/signal")', "memorySignal")
  .replace('await import("../db")', "dbModule")
  .replace('await import("./memory/owner-ops")', "ownerOps");
const code = ts.transpileModule(
  'return async function () { let primaryDispatched = false; let primaryReservationId: any; ' + extracted + ' return new Response("existing path"); };',
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;

async function runTurn(options: { blocked?: boolean; fail?: boolean; off?: boolean; noHeader?: boolean } = {}) {
  const keys = ["GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY", "NVIDIA_API_KEY"] as const;
  const previous = keys.map(key => process.env[key]);
  const originalFetch = globalThis.fetch;
  const log: string[] = [];
  const saved: any[] = [];
  const prompts: string[] = [];
  try {
    for (const key of keys) process.env[key] = "";
    process.env.GROQ_API_KEY = "test-groq-key";
    globalThis.fetch = (async (_input: any, init: any) => {
      prompts.push(JSON.parse(init.body).messages[0].content);
      return options.fail ? new Response("fail", { status: 500 }) : Response.json({ choices: [{ message: { content: "Jasmine tea." } }] });
    }) as typeof fetch;
    const body: any = {
      text: "Hello, what is my favorite drink?", memory: options.off ? "off" : "on", chatId: "chat-1",
      memoryContext: options.off ? [] : [{ id: "note-1", text: "My favorite drink is jasmine tea." }],
      saveMemory: "The user likes jasmine tea.",
    };
    const headers = new Headers({ "x-mind-turn-id": "op-1" });
    if (!options.noHeader) headers.set("x-mind-chat-gateway", "1");
    const context: Record<string, any> = {
      body, request: new Request("http://localhost/api/mind/turn", { method: "POST", headers }), userId: "owner",
      initialHistory: [{ role: "user", content: "earlier message" }],
      sanitizeAttachments: () => [], consequentialSpeechRefusal: () => null, destructiveSpeechRefusal: () => null,
      parseModelControls: () => ({ ok: true }), chatTurnTimeoutMs: () => 30000,
      json: (b: unknown, status = 200) => Response.json(b, { status }),
      checkStop: async () => null,
      preflight: async () => { log.push("preflight"); return options.blocked ? new Response("blocked", { status: 403 }) : null; },
      markPrimaryDispatched: () => { log.push("dispatch"); },
      settlePrimary: async () => { log.push("settle"); },
      assertCurrentMemoryContext: async () => ({ ok: true }), assertOwnerMemoryDispatch: async () => ({ ok: true }),
      recordRouterClassification: async () => { log.push("classify"); },
      directTurnContext: (b: any, text: string, history: any[]) => assembleTurn({ memory: b.memory, history, text, memoryContext: b.memoryContext }),
      turnGateway, memorySignal, dbModule: { getSql: async () => ({}) },
      ownerOps: { createOwnerMemory: async (_sql: any, owner: string, input: any) => { saved.push({ owner, ...input }); return { ok: true, item: { id: "saved-1" } }; } },
    };
    const names = Object.keys(context);
    const fn = new Function(...names, code)(...names.map(name => context[name]));
    const response: Response = await fn();
    return { response, log, saved, prompts };
  } finally {
    globalThis.fetch = originalFetch;
    keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
  }
}

test("server gateway turn records receipts, uses saved memory, saves memory and returns the badge route", async () => {
  const { response, log, saved, prompts } = await runTurn();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /jasmine tea/);
  assert.match(prompts[0], /earlier message/);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].owner, "owner");
  assert.equal(saved[0].chatId, "chat-1");
  assert.deepEqual(log, ["preflight", "dispatch", "settle", "classify"]);

  const raw = await response.clone().text();
  const done: any = pullMindEvents(raw).events.find(event => event.event === "done");
  assert.deepEqual(done.usedIds, ["note-1"]);
  assert.ok(done.contextReceipt);
  assert.equal(done.memorySaved, true);
  assert.equal(done.savedMemoryId, "saved-1");
  assert.equal(done.gatewayRoute.category, "chat");

  const receipts: any[] = [];
  const initial: any = { id: "op-1/answer", operationId: "op-1", stage: "answer", chatId: "chat-1", channel: "chat", at: new Date().toISOString(), provider: "grok", model: "unknown", requestId: null, promptTokens: null, completionTokens: null, outcome: "unconfirmed", dispatched: true };
  const tracked = trackUsageResponse(response, initial, async receipt => { receipts.push(receipt); });
  const calls: string[] = [];
  const client = await consumeMindTurn({
    fetchImpl: (async (url: any) => { calls.push(String(url)); return tracked; }) as typeof fetch,
    headers: { "x-mind-chat-gateway": "1" }, url: "http://localhost/api/mind/turn", body: {},
    signal: new AbortController().signal, onDelta: () => {},
  });
  assert.deepEqual(calls, ["http://localhost/api/mind/turn"]);
  assert.ok(client.ok);
  assert.equal(client.provider, "Auto · chat");
  assert.equal(client.model, "groq/openai/gpt-oss-120b");
  assert.equal(client.memorySaved, true);
  assert.deepEqual(client.usedIds, ["note-1"]);
  assert.equal(receipts[0].provider, "groq");
  assert.equal(receipts[0].model, "openai/gpt-oss-120b");
  assert.equal(receipts[0].outcome, "completed");
});

test("server gateway turn does not store memory when memory is off", async () => {
  const { response, saved, prompts } = await runTurn({ off: true });
  const done: any = pullMindEvents(await response.text()).events.find(event => event.event === "done");
  assert.equal(saved.length, 0);
  assert.equal(done.memorySaved, false);
  assert.deepEqual(done.usedIds, []);
  assert.doesNotMatch(prompts[0], /jasmine tea/);
});

test("server gateway failure leaves the existing model path and saves no memory", async () => {
  const { response, saved } = await runTurn({ fail: true });
  assert.equal(await response.text(), "existing path");
  assert.equal(saved.length, 0);
});

test("server gateway respects preflight refusal", async () => {
  const { response, prompts, saved } = await runTurn({ blocked: true });
  assert.equal(response.status, 403);
  assert.equal(prompts.length, 0);
  assert.equal(saved.length, 0);
});

test("server turn without the Chat gateway header keeps the existing path", async () => {
  const { response, prompts } = await runTurn({ noHeader: true });
  assert.equal(await response.text(), "existing path");
  assert.equal(prompts.length, 0);
});
