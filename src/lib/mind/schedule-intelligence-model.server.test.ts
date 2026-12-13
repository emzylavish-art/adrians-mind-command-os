import assert from "node:assert/strict";
import test from "node:test";
import { emptyScheduleDiscovery } from "./schedule-intelligence.ts";
import { modelAssistScheduleDiscovery } from "./schedule-intelligence-model.server.ts";
import type { Chat, Workspace } from "./types.ts";

const now = "2026-12-12T12:00:00.000Z";
function workspaceWithMessages(): Pick<Workspace, "chats" | "scheduleDiscovery"> {
  const chats: Chat[] = [
    {
      id: "chat-a", title: "Dentist", memory: "off", temporary: false, autonomy: "ask", projectId: null,
      messages: [{ id: "message-a", role: "user", content: "I need to call the dentist tomorrow to confirm the appointment.", at: now }],
      retrievalLog: [],
    },
    {
      id: "chat-b", title: "Follow-up", memory: "off", temporary: false, autonomy: "ask", projectId: null,
      messages: [{ id: "message-b", role: "user", content: "I should phone the dentist tomorrow about confirming the appointment.", at: now }],
      retrievalLog: [],
    },
  ];
  const state = emptyScheduleDiscovery();
  state.settings = { ...state.settings, scope: "all", modelAssisted: true };
  state.index = [
    { chatId: "chat-a", messageId: "message-a", projectId: null, messageAt: now, contentHash: "a".repeat(64), indexedAt: now },
    { chatId: "chat-b", messageId: "message-b", projectId: null, messageAt: now, contentHash: "b".repeat(64), indexedAt: now },
  ];
  return { chats, scheduleDiscovery: state };
}
function modelReply(suggestions: unknown[]) {
  return JSON.stringify({ suggestions });
}
function routeSuccess(text: string) {
  return async () => ({ ok: true, text }) as Awaited<ReturnType<typeof import("./provider-call.ts").routeSelectedModel>>;
}


test("explicit OpenRouter selection uses the configured free model and configured free fallback", async () => {
  const workspace = workspaceWithMessages();
  workspace.scheduleDiscovery!.settings = {
    ...workspace.scheduleDiscovery!.settings, localOnly: false, modelProvider: "openrouter",
    modelId: "openai/gpt-oss-20b:free", fallbackModels: ["meta-llama/llama-3.3-70b-instruct:free"],
  };
  const tried: string[] = [];
  const result = await modelAssistScheduleDiscovery(workspace, now, { OPENROUTER_API_KEY: "test-key" }, {
    isLocal: () => false,
    route: async input => {
      const modelName = input.env?.OPENROUTER_MODEL ?? "";
      tried.push(input.id + ":" + modelName);
      if (modelName === "openai/gpt-oss-20b:free") return { ok: false, error: "model unavailable" } as Awaited<ReturnType<typeof import("./provider-call.ts").routeSelectedModel>>;
      return { ok: true, text: modelReply([{ sourceMessageIds: ["message-a"], title: "Call dentist", category: "appointment" }]) } as Awaited<ReturnType<typeof import("./provider-call.ts").routeSelectedModel>>;
    },
  });
  assert.deepEqual(tried, ["openrouter:openai/gpt-oss-20b:free", "openrouter:meta-llama/llama-3.3-70b-instruct:free"]);
  assert.equal(result.state.modelStatus, "ready");
  assert.equal(result.state.modelName, "meta-llama/llama-3.3-70b-instruct:free");
});


test("adding OpenRouter credentials bypasses the unavailable-provider retry cooldown", async () => {
  const workspace = workspaceWithMessages();
  workspace.scheduleDiscovery!.settings = { ...workspace.scheduleDiscovery!.settings, localOnly: false, modelProvider: "openrouter" };
  const unavailable = await modelAssistScheduleDiscovery(workspace, now, {}, { isLocal: () => false });
  assert.equal(unavailable.state.modelStatus, "unavailable");
  assert.equal(unavailable.state.modelReviewedFingerprint?.length, 64);
  let calls = 0;
  const retried = await modelAssistScheduleDiscovery(
    { ...workspace, scheduleDiscovery: unavailable.state },
    new Date(Date.parse(now) + 60_000).toISOString(),
    { OPENROUTER_API_KEY: "test-key" },
    { isLocal: () => false, route: async () => { calls++; return { ok: true, text: modelReply([]) } as Awaited<ReturnType<typeof import("./provider-call.ts").routeSelectedModel>>; } },
  );
  assert.equal(calls, 1);
  assert.equal(retried.state.modelStatus, "ready");
});

test("unchanged unavailable provider configuration is throttled briefly rather than retried every tick", async () => {
  const workspace = workspaceWithMessages();
  workspace.scheduleDiscovery!.settings = { ...workspace.scheduleDiscovery!.settings, localOnly: false, modelProvider: "openrouter" };
  const unavailable = await modelAssistScheduleDiscovery(workspace, now, {}, { isLocal: () => false });
  let calls = 0;
  const repeated = await modelAssistScheduleDiscovery(
    { ...workspace, scheduleDiscovery: unavailable.state },
    new Date(Date.parse(now) + 60_000).toISOString(),
    {},
    { isLocal: () => false, route: async () => { calls++; return { ok: true, text: modelReply([]) } as Awaited<ReturnType<typeof import("./provider-call.ts").routeSelectedModel>>; } },
  );
  assert.equal(calls, 0);
  assert.equal(repeated.changed, false);
});

test("OpenRouter schedule review refuses paid models and does not send private excerpts", async () => {
  const workspace = workspaceWithMessages();
  workspace.scheduleDiscovery!.settings = {
    ...workspace.scheduleDiscovery!.settings, localOnly: false, modelProvider: "openrouter",
    modelId: "anthropic/claude-sonnet-4.5", fallbackModels: [],
  };
  let calls = 0;
  const result = await modelAssistScheduleDiscovery(workspace, now, { OPENROUTER_API_KEY: "test-key" }, {
    isLocal: () => false,
    route: async () => { calls++; return { ok: true, text: modelReply([]) } as Awaited<ReturnType<typeof import("./provider-call.ts").routeSelectedModel>>; },
  });
  assert.equal(calls, 0);
  assert.equal(result.state.modelStatus, "error");
  assert.match(result.state.modelError ?? "", /only permits free OpenRouter models/);
});

test("OpenRouter schedule review remains unavailable without an explicit API key", async () => {
  const workspace = workspaceWithMessages();
  workspace.scheduleDiscovery!.settings = { ...workspace.scheduleDiscovery!.settings, localOnly: false, modelProvider: "openrouter" };
  let calls = 0;
  const result = await modelAssistScheduleDiscovery(workspace, now, {}, {
    isLocal: () => false,
    route: async () => { calls++; return { ok: true, text: modelReply([]) } as Awaited<ReturnType<typeof import("./provider-call.ts").routeSelectedModel>>; },
  });
  assert.equal(calls, 0);
  assert.equal(result.state.modelStatus, "unavailable");
  assert.match(result.state.modelError ?? "", /OPENROUTER_API_KEY is not configured/);
});

test("local model groups related commitments across chats without inventing dates", async () => {
  const workspace = workspaceWithMessages();
  const result = await modelAssistScheduleDiscovery(workspace, now, { LOCAL_MODEL_URL: "http://127.0.0.1:11434/api/generate", OLLAMA_MODEL: "adrian-local" }, {
    isLocal: () => true,
    route: routeSuccess(modelReply([{
      sourceMessageIds: ["message-a", "message-b", "invented-id"],
      title: "Confirm dentist appointment",
      description: "Call the dentist to confirm the appointment.",
      category: "appointment",
      dueAt: "2030-01-01T10:00:00.000Z",
    }])),
  });
  assert.equal(result.state.modelStatus, "ready");
  assert.equal(result.state.modelName, "adrian-local");
  assert.equal(result.state.suggestions.length, 1);
  assert.equal(result.state.suggestions[0]?.sources.length, 2);
  assert.equal(result.state.suggestions[0]?.dueAt, null);
  assert.equal(result.state.suggestions[0]?.category, "appointment");
  assert.equal(result.state.modelReviewedFingerprint?.length, 64);
});

test("local model automatically falls back to the next configured local Ollama model", async () => {
  const workspace = workspaceWithMessages();
  const tried: string[] = [];
  const result = await modelAssistScheduleDiscovery(workspace, now, {
    LOCAL_MODEL_URL: "http://localhost:11434/api/generate",
    OLLAMA_MODEL: "preferred",
    OLLAMA_FALLBACK_MODELS: "fallback",
  }, {
    isLocal: () => true,
    route: async input => {
      const model = input.env?.OLLAMA_MODEL ?? "";
      tried.push(model);
      if (model === "preferred") return { ok: false, error: "model unavailable" } as Awaited<ReturnType<typeof import("./provider-call.ts").routeSelectedModel>>;
      return { ok: true, text: modelReply([{ sourceMessageIds: ["message-a"], title: "Call dentist", category: "appointment" }]) } as Awaited<ReturnType<typeof import("./provider-call.ts").routeSelectedModel>>;
    },
  });
  assert.deepEqual(tried, ["preferred", "fallback"]);
  assert.equal(result.state.modelName, "fallback");
  assert.equal(result.state.suggestions.length, 1);
});

test("model-assisted review never sends private conversation text to a non-loopback endpoint", async () => {
  const workspace = workspaceWithMessages();
  let calls = 0;
  const result = await modelAssistScheduleDiscovery(workspace, now, {
    LOCAL_MODEL_URL: "https://remote-provider.example/v1",
    OLLAMA_MODEL: "adrian-local",
  }, {
    isLocal: () => false,
    route: async () => { calls++; return { ok: true, text: modelReply([]) } as Awaited<ReturnType<typeof import("./provider-call.ts").routeSelectedModel>>; },
  });
  assert.equal(calls, 0);
  assert.equal(result.state.modelStatus, "unavailable");
  assert.equal(result.state.suggestions.length, 0);
});

test("invalid model structure is rejected without creating or approving suggestions", async () => {
  const workspace = workspaceWithMessages();
  const result = await modelAssistScheduleDiscovery(workspace, now, {
    LOCAL_MODEL_URL: "http://127.0.0.1:11434/api/generate", OLLAMA_MODEL: "adrian-local",
  }, { isLocal: () => true, route: routeSuccess("not JSON") });
  assert.equal(result.state.modelStatus, "error");
  assert.equal(result.state.suggestions.length, 0);
  assert.equal(result.state.modelReviewedFingerprint?.length, 64);
});

test("review fingerprint prevents repeating the same successful local model scan", async () => {
  const workspace = workspaceWithMessages();
  const first = await modelAssistScheduleDiscovery(workspace, now, {
    LOCAL_MODEL_URL: "http://127.0.0.1:11434/api/generate", OLLAMA_MODEL: "adrian-local",
  }, { isLocal: () => true, route: routeSuccess(modelReply([])) });
  let calls = 0;
  const second = await modelAssistScheduleDiscovery({ ...workspace, scheduleDiscovery: first.state }, now, {
    LOCAL_MODEL_URL: "http://127.0.0.1:11434/api/generate", OLLAMA_MODEL: "adrian-local",
  }, { isLocal: () => true, route: async () => { calls++; return { ok: true, text: modelReply([]) } as Awaited<ReturnType<typeof import("./provider-call.ts").routeSelectedModel>>; } });
  assert.equal(second.changed, false);
  assert.equal(calls, 0);
});


test("semantic review selects the globally newest 100 messages independent of chat storage order", async () => {
  const state = emptyScheduleDiscovery();
  state.settings = { ...state.settings, scope: "all", modelAssisted: true };
  const chats: Chat[] = [];
  const index = [];
  for (let i = 0; i < 101; i++) {
    const id = "message-" + i;
    const chatId = "chat-" + i;
    const at = new Date(Date.parse(now) + i * 60_000).toISOString();
    chats.push({
      id: chatId, title: "Conversation " + i, memory: "off", temporary: false, autonomy: "ask", projectId: null,
      messages: [{ id, role: "user", content: "I need to follow up on task " + i + " tomorrow.", at }],
      retrievalLog: [],
    });
    index.push({ chatId, messageId: id, projectId: null, messageAt: at, contentHash: String(i), indexedAt: now });
  }
  // Reverse storage order to prove batching is based on message time, not chat order.
  state.index = index.reverse();
  let captured: Array<{ id: string; at: string }> = [];
  await modelAssistScheduleDiscovery({ chats, scheduleDiscovery: state }, now, {
    LOCAL_MODEL_URL: "http://127.0.0.1:11434/api/generate", OLLAMA_MODEL: "adrian-local",
  }, {
    isLocal: () => true,
    route: async input => {
      const payload = JSON.parse(String(input.prompt)) as { messages: Array<{ id: string; at: string }> };
      captured = payload.messages;
      return { ok: true, text: modelReply([]) } as Awaited<ReturnType<typeof import("./provider-call.ts").routeSelectedModel>>;
    },
  });
  assert.equal(captured.length, 100);
  assert.equal(captured[0]?.id, "message-1");
  assert.equal(captured.at(-1)?.id, "message-100");
});
