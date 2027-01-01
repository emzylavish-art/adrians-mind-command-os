import { useEffect, useId, useLayoutEffect, useMemo, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { Msg } from "@/lib/mind/types";

export type MessageSearchHit = {
  id: string;
  kind: "message" | "partial";
  role: Msg["role"];
  excerpt: string;
};

/** Searches only text held in the current conversation; never sends a request. */
export type SearchScope = "all" | "user" | "assistant" | "partial";

export function searchMessageText(messages: readonly Msg[], query: string, scope: SearchScope = "all", limit = 30) {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return { hits: [] as MessageSearchHit[], total: 0 };
  const hits: MessageSearchHit[] = [];
  let total = 0;
  for (const message of messages) {
    for (const [kind, text] of [["message", message.content], ["partial", message.partialReply]] as const) {
      if (!text) continue;
      if (scope === "partial" && kind !== "partial") continue;
      if (scope === "user" && (kind !== "message" || message.role !== "user")) continue;
      if (scope === "assistant" && (kind !== "message" || message.role !== "assistant")) continue;
      const index = text.toLocaleLowerCase().indexOf(needle);
      if (index < 0) continue;
      total++;
      if (hits.length >= limit) continue;
      const start = Math.max(0, index - 55);
      const end = Math.min(text.length, index + needle.length + 95);
      hits.push({ id: message.id, kind, role: message.role, excerpt: `${start ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}` });
    }
  }
  return { hits, total };
}

export function ChatMessageSearch({ messages, onOpen }: { messages: readonly Msg[]; onOpen: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<SearchScope>("all");
  const inputId = useId();
  const scopeId = useId();
  const result = useMemo(() => searchMessageText(messages, query, scope), [messages, query, scope]);
  const searching = Boolean(query.trim());
  return <details className="chat-thread-search text-sm" data-testid="chat-thread-search">
    <summary className="chat-thread-search__trigger min-h-9 cursor-pointer content-center font-medium">Find in conversation</summary>
    <div className="pb-2">
      <label htmlFor={inputId} className="block text-xs text-muted">Search message text</label>
      <div className="mt-1 flex gap-2">
        <input id={inputId} type="search" value={query} onChange={event => setQuery(event.target.value)} className="min-h-11 min-w-0 flex-1 rounded-panel border border-line bg-bg px-3 text-fg" />
        {query && <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setQuery("")}>Clear</button>}
      </div>
      <label htmlFor={scopeId} className="mt-2 block text-xs text-muted">Search within</label>
      <select id={scopeId} className="mt-1 min-h-11 max-w-full rounded-panel border border-line bg-bg px-3 text-fg" value={scope} onChange={event => setScope(event.target.value as SearchScope)}>
        <option value="all">All message text</option>
        <option value="user">Your messages</option>
        <option value="assistant">Assistant messages</option>
        <option value="partial">Incomplete responses</option>
      </select>
      <p className="mt-1 text-xs text-muted">Searches text currently in this conversation, including incomplete responses. Attachments and other conversations are not searched.</p>
      {searching && <div className="mt-2" aria-live="polite">
        <p>{result.total === 0 ? "No matching message text." : `${result.total} matching ${result.total === 1 ? "text" : "texts"}${result.total > result.hits.length ? `; showing the first ${result.hits.length}` : ""}.`}</p>
        {result.hits.length > 0 && <ol className="mt-2 max-h-64 space-y-2 overflow-auto">
          {result.hits.map(hit => <li key={`${hit.id}:${hit.kind}`}>
            <button type="button" className="min-h-11 w-full rounded-panel border border-line p-2 text-left" onClick={() => onOpen(hit.id)}>
              <span className="block text-xs font-semibold">{hit.kind === "partial" ? "Incomplete response" : hit.role === "user" ? "You" : "Assistant"}</span>
              <span className="block whitespace-pre-wrap break-words">{hit.excerpt}</span>
            </button>
          </li>)}
        </ol>}
      </div>}
    </div>
  </details>;
}

/** Reveal an existing turn without changing the conversation or triggering network work. */
export function useChatSearchNavigation({ chatId, revealMessageId, messages, transcript, following, previousScrollTop, setDetached, setDismissedMessages, savePosition }: {
  chatId?: string;
  revealMessageId?: string;
  messages: readonly Msg[];
  transcript: RefObject<HTMLDivElement | null>;
  following: RefObject<boolean>;
  previousScrollTop: RefObject<number>;
  setDetached: Dispatch<SetStateAction<boolean>>;
  setDismissedMessages: Dispatch<SetStateAction<Set<string>>>;
  savePosition: (top: number) => void;
}) {
  const [jump, setJump] = useState<{ chatId: string; id: string; sequence: number; externalTarget?: string } | null>(null);
  const target = jump && jump.chatId === chatId && jump.externalTarget === revealMessageId ? jump.id : undefined;
  useEffect(() => { setJump(null); }, [chatId]);
  function openResult(id: string) {
    if (!chatId || !messages.some(message => message.id === id)) return;
    following.current = false;
    setDetached(true);
    setDismissedMessages(current => { const next = new Set(current); next.delete(id); return next; });
    setJump(current => ({ chatId, id, sequence: (current?.sequence ?? 0) + 1, externalTarget: revealMessageId }));
  }
  useLayoutEffect(() => {
    if (!jump || jump.chatId !== chatId || jump.externalTarget !== revealMessageId) return;
    const pane = transcript.current;
    const element = document.getElementById(`message-${jump.id}`);
    if (!pane || !element || !pane.contains(element)) return;
    pane.scrollTop += element.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    element.focus({ preventScroll: true });
    previousScrollTop.current = pane.scrollTop;
    savePosition(pane.scrollTop);
  // This runs on explicit navigation, not on unrelated streaming updates.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, chatId, revealMessageId]);
  return { target, openResult };
}
