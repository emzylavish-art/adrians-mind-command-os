import { useEffect, useRef, useState } from "react";

export function useChatReplyCopy(chatId: string | undefined) {
  const [copiedReply, setCopiedReply] = useState<{ id: string; kind: "partial" | "message" } | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const copyScope = useRef({ chatId: chatId, request: 0 });
  const copyFlight = useRef(false);
  if (copyScope.current.chatId !== chatId) copyScope.current = { chatId: chatId, request: copyScope.current.request + 1 };
  useEffect(() => {
    setCopiedReply(null); setCopyError(null);
    return () => { copyScope.current.request++; };
  }, [chatId]);

  async function copyReply(id: string, kind: "partial" | "message", text: string) {
    if (copyFlight.current) { setCopyError("A copy is still in progress. Wait for it to finish."); return; }
    const scope = copyScope.current, request = ++scope.request;
    const current = () => copyScope.current === scope && scope.request === request;
    setCopiedReply(null); setCopyError(null);
    if (!navigator.clipboard?.writeText) { setCopyError("Clipboard is unavailable. Select the text and copy it manually."); return; }
    copyFlight.current = true;
    try {
      await navigator.clipboard.writeText(text);
      if (current()) { setCopyError(null); setCopiedReply({ id, kind }); }
    } catch {
      if (current()) setCopyError("Copy failed. Select the text and copy it manually.");
    } finally {
      copyFlight.current = false;
    }
  }
  return { copiedReply, copyError, copyReply };
}
