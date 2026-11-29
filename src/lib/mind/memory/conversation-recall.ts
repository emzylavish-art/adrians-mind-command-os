import type { Chat, Workspace } from "../types.ts";

const common = new Set("a the and was were what when could would did does are from have about earlier other chat chats previous conversation conversations please tell recall said say that this with our you your me last remember again we in on to it discuss discussed talk talked of my do".split(" "));

function eligible(chat: Chat): boolean {
  return chat.memory === "on" && !chat.temporary && !chat.archived && !chat.agentId &&
    chat.contextPolicy?.history !== false && chat.contextPolicy?.projectConversations !== false;
}

/** Text excerpts only. Recomputed from the current owner's snapshot before each provider dispatch. */
export function conversationRecall(ws: Workspace, current: Chat, query: string) {
  if (!eligible(current) || (current.projectId && (current.contextPolicy?.projectConversations !== true ||
    !ws.projects.some(project => project.id === current.projectId)))) return [];
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].filter(word => !common.has(word)).slice(0, 20);
  const recent = /\b(?:previous|last|earlier|other) (?:chat|conversation)\b/i.test(query);
  if (!words.length && !recent) return [];
  const candidates: { id: string; text: string; score: number; at: string }[] = [];
  const deleted = new Set(ws.deletedChatIds ?? []);
  for (const source of ws.chats) {
    if (source.id === current.id || !eligible(source) || deleted.has(source.id) || source.projectId !== current.projectId) continue;
    const title = source.title.toLowerCase();
    const titleScore = words.filter(word => title.includes(word)).length * 3;
    for (const message of source.messages) {
      if (!message.content.trim() || message.kind === "error" || (message.replyStatus && message.replyStatus !== "complete") || message.delivery || message.model === "local-tool") continue;
      const content = message.content.toLowerCase();
      const matches = words.map(word => content.indexOf(word)).filter(index => index >= 0);
      const score = titleScore + matches.length;
      if (!score && !(recent && words.length === 0)) continue;
      const start = Math.max(0, (matches.length ? Math.min(...matches) : 0) - 140);
      const excerpt = message.content.slice(start, start + 700);
      candidates.push({ id: "chat-excerpt:" + JSON.stringify([source.id, message.id]), text: JSON.stringify({ conversation: source.title.slice(0,120), role: message.role, start, excerpt }), score, at: message.at });
      candidates.sort((a, b) => b.score - a.score || b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
      if (candidates.length > 3) candidates.pop();
    }
  }
  return candidates.map(({ id, text }) => ({ id, text }));
}
