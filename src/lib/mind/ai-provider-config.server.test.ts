import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../db.ts";
import {
  aiProviderSpeechCredential,
  canonicalProviderBase,
  deleteAiProvider,
  discoverAiModels,
  executeCustomAgentRound,
  executeCustomChat,
  listAiProviderDependencies,
  listAiProviders,
  readBoundedProviderResponseText,
  recordModelExecution,
  rotateAiProviderKey,
  saveAiProvider,
  setAiProviderModel,
  validateCustomAgentProviderSelection,
  validateCustomProviderSelection,
} from "./ai-provider-config.server.ts";

function fakeSql() {
  const queries: { query: string; params: unknown[] }[] = [];
  const sql = {
    query: async <T>(query: string, params: unknown[] = []) => {
      queries.push({ query, params });
      return [] as T[];
    },
  } as unknown as Sql;
  return { sql, queries };
}

test("custom-provider response reader caps streaming bytes and cancels without buffering the remainder", async () => {
  let reads = 0;
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(reads === 1 ? 2 : 1));
      if (reads === 2) controller.enqueue(new Uint8Array(50_000));
    },
    cancel() { canceled = true; },
  });
  await assert.rejects(readBoundedProviderResponseText(new Response(stream), 2), /exceeded the allowed size/i);
  assert.equal(reads, 2);
  assert.equal(canceled, true);
});

test("canonicalProviderBase maps official web console URLs to API bases", () => {
  assert.equal(canonicalProviderBase("https://platform.openai.com/api-keys"), "https://api.openai.com/v1");
  assert.equal(canonicalProviderBase("https://openrouter.ai/settings/keys"), "https://openrouter.ai/api/v1");
  assert.equal(canonicalProviderBase("https://custom.example/v1"), "https://custom.example/v1");
});

test("ai-provider-config rejects blank owner ids before issuing SQL", async () => {
  const { sql, queries } = fakeSql();
  assert.deepEqual(await listAiProviders("   ", { sql }), []);
  assert.equal((await saveAiProvider("  ", { label: "X", baseUrl: "https://api.openai.com/v1", apiKey: "sk-test" }, { sql })).ok, false);
  assert.equal((await deleteAiProvider(" ", "11111111-1111-4111-8111-111111111111", { sql })).ok, false);
  assert.equal((await aiProviderSpeechCredential("  ", "11111111-1111-4111-8111-111111111111", { sql })).ok, false);
  assert.equal((await validateCustomProviderSelection("  ", { id: "id-1", model: "m" }, { sql })).ok, false);
  assert.equal((await listAiProviderDependencies("  ", "id-1", { sql })).ok, false);
  assert.equal((await rotateAiProviderKey("  ", "id-1", "sk-test", { sql })).ok, false);
  assert.equal((await setAiProviderModel("  ", "id-1", "gpt-5", { sql })).ok, false);
  assert.equal((await discoverAiModels("  ", "id-1", { sql })).ok, false);
  assert.equal((await validateCustomAgentProviderSelection("  ", { id: "id-1", model: "m" }, { sql })).ok, false);
  assert.equal((await executeCustomAgentRound("  ", { id: "id-1", model: "m" }, [], [], new AbortController().signal, { sql })).ok, false);
  assert.equal((await executeCustomChat("  ", { id: "id-1", model: "m" }, [], undefined, { sql })).ok, false);
  await assert.rejects(() => recordModelExecution(sql, "  ", "p1", "m1", { outcome: "succeeded", at: "2026-12-16T00:00:00Z", requestedModel: "m1" }));
  await assert.rejects(() => recordModelExecution(sql, "owner-1", " ", "m1", { outcome: "succeeded", at: "2026-12-16T00:00:00Z", requestedModel: "m1" }));
  assert.equal(queries.length, 0);
});

test("validateCustomProviderSelection returns normalized host so non-OpenRouter :free cannot spoof zero-spend", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const sql = {
    query: async <T>() => [{
      id,
      label: "Custom Paid",
      base_url: "https://paid.example/v1",
      key_ciphertext: "cipher",
      default_model: "model:free",
      models: ["model:free"],
      status: "catalogued",
      last_error: "",
    }] as T[],
  } as unknown as Sql;
  const res = await validateCustomProviderSelection("owner-1", { id, model: "model:free" }, { sql, decrypt: () => "sk-synthetic" });
  assert.equal(res.ok, true);
  if (res.ok) assert.equal(res.host, "paid.example");
});

test("aiProviderSpeechCredential handles malformed stored URL without throwing", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const sql = {
    query: async <T>() => [{
      id,
      label: "Broken",
      base_url: "not-a-valid-url",
      key_ciphertext: "cipher",
      default_model: "m",
      models: ["m"],
      status: "catalogued",
      last_error: "",
    }] as T[],
  } as unknown as Sql;
  const res = await aiProviderSpeechCredential("owner-1", id, { sql, decrypt: () => "sk-synthetic" });
  assert.equal(res.ok, false);
  if (!res.ok) assert.match(res.error, /invalid/i);
});
