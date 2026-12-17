import type { Chat, Msg, Workspace } from "../types.ts";

const common = new Set("a the and was were what when could would did does are from have about earlier other chat chats previous conversation conversations please tell recall said say that this with our you your me last remember again we in on to it discuss discussed talk talked of my do".split(" "));

function eligible(chat: Chat): boolean {
  return chat.memory === "on" && !chat.temporary && !chat.archived && !chat.agentId &&
    chat.contextPolicy?.history !== false && chat.contextPolicy?.projectConversations !== false;
}

function readable(message: Msg): boolean {
  return Boolean(message.content.trim()) && !message.kind && !message.delivery &&
    (!message.replyStatus || message.replyStatus === "complete") && message.model !== "local-tool";
}

const notice = (text: string) => [{ id: "chat-excerpt:lookup", text }];

function readPage(sources: Chat[], title: string, page: number, knownId: boolean) {
  const matches = knownId ? sources.filter(source => source.id === title)
    : sources.filter(source => source.title.toLowerCase() === title.toLowerCase());
  if (!matches.length) return notice("No eligible saved conversation matched that exact title or ID.");
  if (matches.length > 1) return notice("That title matches multiple eligible chats. Ask for a chat by its ID: " +
    matches.slice(0, 8).map(chat => chat.id).join(", "));
  const source = matches[0];
  const notes: { id: string; text: string }[] = [];
  const first = (page - 1) * 3;
  let count = 0;
  for (const message of source.messages) {
    if (!readable(message)) continue;
    const chunks = Math.ceil(message.content.length / 700);
    for (let i = Math.max(0, first - count); i < Math.min(chunks, first + 3 - count); i++) {
      const start = i * 700;
      notes.push({ id: "chat-excerpt:" + JSON.stringify([source.id, message.id, start]),
        text: JSON.stringify({ conversation: source.title, role: message.role, start, excerpt: message.content.slice(start, start + 700) }) });
    }
    count += chunks;
  }
  const pages = Math.ceil(count / 3);
  if (!notes.length) return notice(pages ? "Page is outside this conversation. Available pages: " + pages + "." : "This conversation has no eligible saved message text.");
  return [...notes, ...notice("Showing page " + page + " of " + pages + " of eligible message text. " +
    (page < pages ? "Next request: read chat " + JSON.stringify(source.id) + " page " + (page + 1) : "End of eligible message text."))];
}

/** Text excerpts only. Recomputed from the current owner's snapshot before each provider dispatch. */
export function conversationRecall(ws: Workspace, current: Chat, query: string) {
  const deleted = new Set(ws.deletedChatIds ?? []);
  if (deleted.has(current.id) || !eligible(current) || (current.projectId && (current.contextPolicy?.projectConversations !== true ||
    !ws.projects.some(project => project.id === current.projectId)))) return [];
  const sources = ws.chats.filter(source => source.id !== current.id && eligible(source) &&
    !deleted.has(source.id) && source.projectId === current.projectId &&
    (!source.projectId || source.contextPolicy?.projectConversations === true));
  const named = /^(?:please )?read (?:my |the )?(?:chat|conversation) ["“]([^"”]+)["”](?: page\b\s*(.*?))?[.!?]?$/i.exec(query.trim());
  if (named) {
    // Malformed explicit pagination must not fall through to unrelated semantic recall.
    const requestedPage = named[2];
    if (requestedPage !== undefined && !/^[1-9]\d{0,8}$/.test(requestedPage)) {
      return notice("Use a positive whole-number page (1–999999999) to read that conversation.");
    }
    const knownId = deleted.has(named[1]) || ws.chats.some(source => source.id === named[1]);
    return readPage(sources, named[1], Number(requestedPage ?? 1), knownId);
  }
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].filter(word => !common.has(word)).slice(0, 20);
  const recent = /\b(?:previous|last|earlier|other) (?:chat|conversation)\b/i.test(query);
  if (!words.length && !recent) return [];
  const candidates: { id: string; text: string; score: number; at: string }[] = [];
  for (const source of sources) {
    const title = source.title.toLowerCase();
    const titleScore = words.filter(word => title.includes(word)).length * 3;
    for (const message of source.messages) {
      if (!readable(message)) continue;
      const content = message.content.toLowerCase();
      const matches = words.map(word => content.indexOf(word)).filter(index => index >= 0);
      const score = titleScore + matches.length;
      if (!score && !(recent && words.length === 0)) continue;
      const start = Math.max(0, (matches.length ? Math.min(...matches) : 0) - 140);
      const excerpt = message.content.slice(start, start + 700);
      const entryId = "chat-excerpt:" + JSON.stringify([source.id, message.id]);
      if (candidates.length === 3) {
        const worst = candidates[2]!;
        const cmp = score - worst.score || message.at.localeCompare(worst.at) || worst.id.localeCompare(entryId);
        if (cmp <= 0) continue;
      }
      candidates.push({ id: entryId, text: JSON.stringify({ conversation: source.title.slice(0,120), role: message.role, start, excerpt }), score, at: message.at });
      candidates.sort((a, b) => b.score - a.score || b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
      if (candidates.length > 3) candidates.pop();
    }
  }
  return candidates.map(({ id, text }) => ({ id, text }));
}
