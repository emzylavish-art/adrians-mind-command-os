import { enqueuePersistentRun } from "./fleet.ts";
import type { Chat, Workspace } from "./types.ts";

export function queuePersistentChatTask(ws: Workspace, chat: Chat, goal: string, now = new Date().toISOString()):
  | { ok: true; workspace: Workspace; runId: string }
  | { ok: false; error: string } {
  if (!chat.agentId || chat.temporary || chat.archived) return { ok: false, error: "Persistent Mode requires an active saved bot chat." };
  const policy = chat.persistentMode ?? { enabled: true, durationHours: 2 as const, checkInMinutes: 30 as const, maxModelCalls: 4 };
  if (!policy.enabled) return { ok: false, error: "Persistent Mode is not enabled for this chat." };
  const queued = enqueuePersistentRun(ws, chat.agentId, goal, {
    durationHours: policy.durationHours, checkInMinutes: policy.checkInMinutes, maxModelCalls: policy.maxModelCalls,
  }, chat.id, now);
  if (!queued.ok) return { ok: false, error: queued.error };
  const userMessage = { id: crypto.randomUUID(), at: now, role: "user" as const, content: goal };
  const receipt = { id: crypto.randomUUID(), at: now, role: "assistant" as const,
    content: `Persistent task queued (${queued.run.id}). It will advance when the hosted worker is online. Model steps require your exact approval and use free models only; external browser/mail actions and paid models are not run automatically.`,
    provider: "Persistent worker", model: "queued task" };
  return { ok: true, runId: queued.run.id, workspace: {
    ...queued.ws,
    chats: queued.ws.chats.map(item => item.id === chat.id ? { ...item, messages: [...item.messages, userMessage, receipt] } : item),
  } };
}
