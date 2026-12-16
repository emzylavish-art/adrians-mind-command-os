import { useEffect, useId, useRef, useState } from "react";

/** Only the currently supplied excerpts are exported; this is not a call history. */
function formatSpeakExcerpt(heard?: string, answer?: string): string {
  return [heard && `You: ${heard}`, answer && `Adrian: ${answer}`].filter(Boolean).join("\n");
}

// Clipboard writes cannot be canceled. Keep them single-flight across remounts so
// an older request cannot finish after a newer one and replace its contents.
const clipboardWrite = { pending: false };

type ExportStatus =
  | { kind: "copied"; text: string }
  | { kind: "download"; text: string }
  | { kind: "error"; message: string }
  | null;

export function SpeakTranscript({ heard, answer }: { heard?: string; answer?: string }) {
  const text = formatSpeakExcerpt(heard, answer);
  const excerptId = useId();
  const [status, setStatus] = useState<ExportStatus>(null);
  const [copying, setCopying] = useState(false);
  const flight = useRef(false);
  const mounted = useRef(false);
  const request = useRef(0);
  const textarea = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const generation = request;
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, []);

  async function copyExcerpt() {
    if (!text || flight.current) return;
    if (clipboardWrite.pending) {
      setStatus({ kind: "error", message: "An earlier copy is still pending. Select the excerpt below to copy it manually." });
      return;
    }
    let clipboard: Clipboard | undefined;
    try { clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard; } catch { /* Manual selection remains available. */ }
    if (!clipboard?.writeText) {
      setStatus({ kind: "error", message: "Clipboard is unavailable. Select the excerpt below and copy it manually." });
      return;
    }
    const snapshot = text;
    const generation = ++request.current;
    flight.current = true;
    clipboardWrite.pending = true;
    setCopying(true);
    setStatus(null);
    try {
      await clipboard.writeText(snapshot);
      if (mounted.current && request.current === generation) setStatus({ kind: "copied", text: snapshot });
    } catch {
      if (mounted.current && request.current === generation) {
        setStatus({ kind: "error", message: "Copy failed. Select the excerpt below and copy it manually." });
      }
    } finally {
      flight.current = false;
      clipboardWrite.pending = false;
      if (mounted.current && request.current === generation) setCopying(false);
    }
  }

  function selectExcerpt() {
    if (!text || !textarea.current) return;
    textarea.current.focus();
    textarea.current.select();
  }

  function downloadExcerpt() {
    if (!text) return;
    let url: string | undefined;
    let link: HTMLAnchorElement | undefined;
    try {
      const file = new Blob([text], { type: "text/plain;charset=utf-8" });
      url = URL.createObjectURL(file);
      link = document.createElement("a");
      link.href = url;
      link.download = "speak-excerpt.txt";
      document.body.appendChild(link);
      link.click();
      setStatus({ kind: "download", text });
    } catch {
      setStatus({ kind: "error", message: "The download could not be requested. Select the excerpt below and copy it manually." });
    } finally {
      link?.remove();
      if (url) {
        const createdUrl = url;
        window.setTimeout(() => URL.revokeObjectURL(createdUrl), 1000);
      }
    }
  }

  let feedback = "";
  if (copying) feedback = "Copy requested. It may finish even if you close Speak.";
  else if (status?.kind === "error") feedback = status.message;
  else if (status?.kind === "copied") {
    feedback = status.text === text ? "Current excerpt copied." : "An earlier excerpt was copied. The text has since changed.";
  } else if (status?.kind === "download") {
    feedback = status.text === text ? "Download requested. Check your browser downloads." : "A download of an earlier excerpt was requested. The text has since changed.";
  }

  return <section className="mx-auto mt-3 w-full max-w-3xl rounded-panel border border-line bg-surface p-3 text-left text-sm" aria-label="Current Speak excerpts">
    <h3 className="font-semibold">Current Speak excerpts</h3>
    <p className="mt-1 text-xs text-muted">These are only the latest excerpts shown here. They may be partial, can change, and are not a complete call history.</p>
    {text ? <>
      <label className="mt-3 block text-xs font-semibold" htmlFor={excerptId}>Select or copy the current excerpt</label>
      <textarea id={excerptId} ref={textarea} readOnly value={text} rows={5} className="mt-1 w-full rounded-panel border border-line bg-bg p-2 text-sm text-fg" />
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={selectExcerpt}>Select text</button>
        <button type="button" className="min-h-11 rounded-panel border border-line px-3" disabled={copying} onClick={() => void copyExcerpt()}>{copying ? "Copying…" : "Copy excerpt"}</button>
        <button type="button" className="min-h-11 rounded-panel border border-line px-3" disabled={copying} onClick={downloadExcerpt}>Download text</button>
      </div>
      <p className="mt-2 text-xs text-muted">Copying or downloading shares this text outside the app on this device.</p>
    </> : <p className="mt-2 text-muted">No excerpt is currently available.</p>}
    {feedback && <p className="mt-2 text-xs" role="status">{feedback}</p>}
  </section>;
}
