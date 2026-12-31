import { useId, useMemo, useRef, useState } from "react";
import type { Chat } from "@/lib/mind/types";

type SpeakerFilter = "all" | "user" | "assistant";
type TranscriptOptions = { speaker: SpeakerFilter; includePartial: boolean };
const DEFAULT_OPTIONS: TranscriptOptions = { speaker: "all", includePartial: true };

/** Text snapshots identify uncertainty and omitted media rather than impersonating a full archive. */
export function chatTranscriptText(chat: Pick<Chat, "title" | "messages">, options: TranscriptOptions = DEFAULT_OPTIONS): string {
  const selected = chat.messages.filter(message => options.speaker === "all" || message.role === options.speaker);
  const lines = [
    `Conversation: ${chat.title}`,
    "Text snapshot of locally available messages; not a full workspace archive or execution log.",
    options.speaker === "all" ? "Scope: all message roles." : `Scope: ${options.speaker} messages only.`,
    options.includePartial ? "Saved incomplete responses are included and labeled." : "Saved incomplete response excerpts were excluded by the selected filter.",
    "Images and videos are not included as bytes or links in this text file.",
    "Message content can contain its own headings or delimiters; verify claims against original evidence.",
  ];
  selected.forEach((message, index) => {
    const speaker = message.role === "user" ? "You" : [message.provider, message.model].filter(Boolean).join(" · ") || "Assistant · model unreported";
    lines.push("", `--- Message ${index + 1} ---`, `Speaker: ${speaker}`, `Timestamp: ${message.at || "Not reported"}`);
    if (message.kind === "error") lines.push("Type: Error, not a completed answer.");
    if (message.replyStatus === "interrupted" || message.replyStatus === "streaming") lines.push(`Response state: ${message.replyStatus}; not a completed answer.`);
    if (message.delivery) lines.push(`Delivery state: ${message.delivery}; a saved delivery state does not establish the provider's final outcome.`);
    if (message.deliveryRoute) lines.push(`Requested route: ${message.deliveryRoute.provider} · ${message.deliveryRoute.model ?? message.deliveryRoute.tier}`);
    lines.push("Message text:", message.content || "[No message text]");
    if (message.partialReply && options.includePartial) lines.push("Saved incomplete response (not a completed answer):", message.partialReply);
    else if (message.partialReply) lines.push("[A saved incomplete response was excluded from this snapshot.]");
    if (message.images?.length) {
      lines.push(`Image attachments: ${message.images.length}; image bytes are not included in this text file.`);
      message.images.forEach((image, imageIndex) => lines.push(`- ${image.name || `Image ${imageIndex + 1}`}`));
    }
    if (message.videoUrl) lines.push("A temporary video link was recorded; link and video bytes are not included in this text file.");
  });
  if (!selected.length) lines.push("", "[No messages match the selected scope.]");
  return `${lines.join("\n")}\n`;
}

/** Requests a browser download; it cannot confirm that the browser saved a file. */
export function requestTranscriptDownload(text: string, filename: string, mime: string): boolean {
  let url: string | undefined;
  let link: HTMLAnchorElement | undefined;
  try {
    url = URL.createObjectURL(new Blob([text], { type: mime }));
    link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    return true;
  } catch {
    return false;
  } finally {
    link?.remove();
    if (url) {
      const createdUrl = url;
      window.setTimeout(() => URL.revokeObjectURL(createdUrl), 1000);
    }
  }
}

export function ChatTranscriptReview({ chat }: { chat: Pick<Chat, "id" | "title" | "messages"> }) {
  const [speaker, setSpeaker] = useState<SpeakerFilter>("all");
  const [includePartial, setIncludePartial] = useState(true);
  const [status, setStatus] = useState("");
  const [copying, setCopying] = useState(false);
  const copyPending = useRef(false);
  const currentText = useRef("");
  const speakerId = useId();
  const text = useMemo(() => chatTranscriptText(chat, { speaker, includePartial }), [chat, speaker, includePartial]);
  currentText.current = text;
  const count = chat.messages.filter(message => speaker === "all" || message.role === speaker).length;
  const omittedPartial = chat.messages.filter(message => (speaker === "all" || message.role === speaker) && message.partialReply).length;
  const previewLimit = 6000;

  async function copyText() {
    if (copyPending.current || !count) return;
    const snapshot = text;
    copyPending.current = true;
    setCopying(true);
    setStatus("");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(snapshot);
      if (currentText.current === snapshot) setStatus("Selected transcript text copied. Media bytes are not included.");
    } catch {
      if (currentText.current === snapshot) setStatus("Copy could not be confirmed. You can select the preview manually; long previews may be truncated.");
    } finally {
      copyPending.current = false;
      setCopying(false);
    }
  }

  function downloadText() {
    const requested = requestTranscriptDownload(text, "chat-transcript.txt", "text/plain;charset=utf-8");
    setStatus(requested
      ? `Download requested for ${count} ${count === 1 ? "message" : "messages"}. Check your browser downloads.`
      : "The download could not be requested. The preview remains available below.");
  }

  return <details className="rail-pack text-sm">
    <summary className="flex min-h-11 cursor-pointer items-center">Review text transcript</summary>
    <section aria-label="Text transcript review" className="glass-panel space-y-2 rounded-panel p-3">
      <p className="text-xs text-muted">Review a local snapshot before download. It may contain private conversation text; it is not a complete execution log or workspace archive.</p>
      <label htmlFor={speakerId} className="block text-xs text-muted">Messages to include
        <select id={speakerId} value={speaker} onChange={event => { setSpeaker(event.target.value as SpeakerFilter); setStatus(""); }} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm text-fg">
          <option value="all">All messages</option>
          <option value="user">Your messages only</option>
          <option value="assistant">Assistant messages only</option>
        </select>
      </label>
      <label className="flex min-h-11 items-center gap-2 text-xs">
        <input type="checkbox" checked={includePartial} onChange={event => { setIncludePartial(event.target.checked); setStatus(""); }} /> Include saved incomplete response excerpts
      </label>
      {!includePartial && omittedPartial > 0 && <p className="text-xs text-muted">{omittedPartial} saved incomplete {omittedPartial === 1 ? "excerpt is" : "excerpts are"} excluded and marked as omitted in the file.</p>}
      <p className="text-xs text-muted">{count} {count === 1 ? "message" : "messages"} selected. Images and videos are not downloaded with this text.</p>
      <label className="block text-xs text-muted">Text preview {text.length > previewLimit ? `(first ${previewLimit} characters of ${text.length}; download contains the full selection)` : "(full selection)"}
        <textarea readOnly value={text.slice(0, previewLimit)} rows={10} className="mt-1 w-full rounded-panel border border-line bg-bg p-2 font-mono text-xs text-fg" />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!count} onClick={downloadText} className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50">Download selected text</button>
        <button type="button" disabled={!count || copying} onClick={() => void copyText()} className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50">{copying ? "Copying…" : "Copy selected text"}</button>
      </div>
      <p className="text-xs text-muted">Copy uses the full selection, not just the preview. Once requested, a clipboard write cannot be canceled here.</p>
      {status && <p role="status" className="text-xs">{status}</p>}
    </section>
  </details>;
}
