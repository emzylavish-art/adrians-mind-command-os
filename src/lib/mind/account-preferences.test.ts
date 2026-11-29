import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { accountPreferenceKey, accountPreferences, scopedConsultIds, scopedOllamaConfig } from "./account-preferences.ts";

test("routing, fallback, local endpoint, voice and skill settings belong only to their account", () => {
  const data = new Map<string, string>([["amcos.failover.v1", "grok"]]);
  const raw = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } };
  const a = accountPreferences(raw, "A"), b = accountPreferences(raw, "B");
  for (const key of ["amcos.failover.v1", "amcos.selection.v1", "amcos.ollama.base", "amcos.skills.v1", "adrian-speak-auto-read"]) {
    assert.equal(a.getItem(key), null); a.setItem(key, "A's choice"); assert.equal(b.getItem(key), null);
    b.setItem(key, "B's choice"); assert.equal(accountPreferences(raw, "A").getItem(key), "A's choice");
    b.removeItem(key); assert.equal(a.getItem(key), "A's choice");
  }
  assert.equal(raw.getItem("amcos.failover.v1"), "grok", "legacy data remains available for an explicit migration, never silently adopted");
});

test("missing browser storage is isolated and usable for this session", () => {
  const one = accountPreferences(null, "A"), two = accountPreferences(null, "B");
  one.setItem("provider", "gemini"); assert.equal(one.getItem("provider"), "gemini"); assert.equal(two.getItem("provider"), null);
});

test("a live runner does not adopt another account or a raw legacy address", () => {
  const data = new Map<string, string>([
    ["amcos.ollama.base", "http://127.0.0.1:9"],
    ["amcos.ollama.model", "raw-model"],
    ["amcos.consult-model.v1", "ollama"],
    [accountPreferenceKey("B", "amcos.ollama.base"), "http://127.0.0.1:2000"],
    [accountPreferenceKey("B", "amcos.ollama.model"), "other"],
    [accountPreferenceKey("B", "amcos.consult-model.v1"), "custom:phone:desk"],
    [accountPreferenceKey("A", "amcos.ollama.base"), "http://127.0.0.1:11435"],
    [accountPreferenceKey("A", "amcos.consult-model.v1"), "ollama"],
  ]);
  const raw = { getItem: (key: string) => data.get(key) ?? null, setItem: () => undefined, removeItem: () => undefined };
  assert.deepEqual(scopedOllamaConfig(accountPreferences(raw, "A")), { baseUrl: "http://127.0.0.1:11435", model: undefined });
  assert.deepEqual(scopedConsultIds(accountPreferences(raw, "A")), ["ollama"]);
  assert.deepEqual(scopedConsultIds(accountPreferences(raw, "B")), ["custom:phone:desk"]);
  assert.deepEqual(scopedOllamaConfig(accountPreferences(raw, "B")), { baseUrl: "http://127.0.0.1:2000", model: "other" });
  assert.deepEqual(scopedOllamaConfig(accountPreferences(raw, null)), { baseUrl: undefined, model: undefined });
  assert.deepEqual(scopedConsultIds(accountPreferences(raw, null)), []);
});

test("the live voice session does not read a raw or foreign Ollama key", () => {
  const source = readFileSync(new URL("./voice-live/live-session.ts", import.meta.url), "utf8");
  assert.equal(source.includes('getItem("amcos.ollama.base")'), false);
  assert.equal(source.includes("readStoredConsultIds"), false);
  assert.match(source, /getLocalRunner\?\.\(\)\.baseUrl/);
  assert.match(source, /getConsultIds\?\.\(\) \?\? \[\]/);
});
