import { useId, useRef, useState } from "react";
import type { Msg } from "@/lib/mind/types";

export type RetryReviewTarget = { chatId: string; errorId: string; history: string };

/** Bind confirmation to the entire visible history, including media and delivery metadata. */
export function retryReviewTarget(chatId: string, messages: readonly Msg[], errorId: string): RetryReviewTarget | null {
  const error = messages.at(-1);
  const user = messages.at(-2);
  if (!chatId || !error || error.id !== errorId || error.kind !== "error" || error.role !== "assistant" || !user || user.role !== "user") return null;
  return { chatId, errorId, history: JSON.stringify(messages) };
}

export function retryTargetMatches(chatId: string | null | undefined, messages: readonly Msg[], target: RetryReviewTarget): boolean {
  if (chatId !== target.chatId) return false;
  const current = retryReviewTarget(chatId, messages, target.errorId);
  return current !== null && current.history === target.history;
}

function RetryRequestEvidence({ message }: { message: Msg }) {
  const deliveryLabel = message.delivery === "submitted" ? "Submitted; completion not confirmed"
    : message.delivery === "unconfirmed" ? "Outcome unconfirmed"
      : message.delivery === "stopped" ? "Stopped locally; provider outcome may be unknown"
        : message.delivery === "failed" ? "No completed reply saved"
          : "No delivery state recorded";
  return <dl className="mt-2 grid gap-2 text-muted sm:grid-cols-2">
    <div>
      <dt className="font-semibold text-fg">Recorded delivery</dt>
      <dd>{deliveryLabel}</dd>
    </div>
    <div>
      <dt className="font-semibold text-fg">Original send identifier</dt>
      <dd>{message.deliveryOperationId ? "Recorded; the retry control may use it to check the existing send." : "Not recorded; an earlier outcome may be impossible to reconcile here."}</dd>
    </div>
    <div>
      <dt className="font-semibold text-fg">Route</dt>
      <dd className="break-words">{message.deliveryRoute ? `${message.deliveryRoute.provider} · ${message.deliveryRoute.model ?? message.deliveryRoute.tier}` : "Original route not reported."}</dd>
    </div>
    <div>
      <dt className="font-semibold text-fg">Image attachments</dt>
      <dd>{message.images?.length ? `${message.images.length} recorded. Image availability and provider acceptance are not verified here.` : "None recorded on this message."}</dd>
    </div>
    {message.images?.length ? <div className="sm:col-span-2">
      <dt className="font-semibold text-fg">Recorded attachment names</dt>
      <dd><ul className="list-disc pl-5">{message.images.map((image, index) => <li key={index} className="break-all">{image.name || `Image ${index + 1}`}</li>)}</ul></dd>
    </div> : null}
  </dl>;
}

export function ChatRetryReview({ chatId, messages, errorId, busy, halted, onRetry }: {
  chatId: string;
  messages: readonly Msg[];
  errorId: string;
  busy: boolean;
  halted: boolean;
  onRetry: (target: RetryReviewTarget) => void;
}) {
  const [review, setReview] = useState<RetryReviewTarget | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const [copying, setCopying] = useState(false);
  const copyPending = useRef(false);
  const currentHistory = useRef<string | null>(null);
  const submittedRef = useRef(false);
  const titleId = useId();
  const current = retryReviewTarget(chatId, messages, errorId);
  currentHistory.current = current?.history ?? null;
  const user = current ? messages.at(-2) : undefined;
  const unchanged = review !== null && retryTargetMatches(chatId, messages, review);
  const unavailable = busy || halted;

  if (!current || !user) return <p className="basis-full text-xs text-muted">Retry is unavailable for this error because it is not the latest error immediately after a user message. Review the conversation before starting another request.</p>;

  function startReview() {
    if (unavailable || submittedRef.current || !current) return;
    setReview(current);
  }

  async function copyRequest() {
    if (!user || !review || !unchanged || copyPending.current) return;
    const history = review.history;
    copyPending.current = true;
    setCopying(true);
    setCopyStatus("");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(user.content);
      if (currentHistory.current === history) setCopyStatus("Message text copied. Attachments are not included.");
    } catch {
      if (currentHistory.current === history) setCopyStatus("Copy could not be confirmed. Select the message text above to copy it manually.");
    } finally {
      copyPending.current = false;
      setCopying(false);
    }
  }

  function confirm() {
    if (unavailable || submittedRef.current || !review || !retryTargetMatches(chatId, messages, review)) return;
    submittedRef.current = true;
    setSubmitted(true);
    onRetry(review);
  }

  return <div className="basis-full text-xs">
    {!review && <button type="button" className="min-h-11 rounded-full px-3" disabled={unavailable || submitted} onClick={startReview}>Review retry</button>}
    {unavailable && !review && <p className="text-muted">{halted ? "Emergency stop is on; retry is unavailable." : "Wait for the current response to finish before reviewing retry."}</p>}
    {review && <section aria-labelledby={titleId} className="mt-1 rounded-panel border border-line bg-surface p-3">
      <h3 id={titleId} className="font-semibold">Review the latest request</h3>
      <p className="mt-1 text-muted">The retry action uses the latest eligible message, not an independently verified association with this error. Check that it is the request you intend.</p>
      <div className="mt-2 rounded-panel border border-line p-2">
        <p className="font-semibold">Latest user message</p>
        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words font-sans" tabIndex={0}>{user.content || "No message text"}</pre>
        <button type="button" className="mt-1 min-h-11 rounded-panel border border-line px-3 disabled:opacity-50" disabled={!unchanged || copying || !user.content} onClick={() => void copyRequest()}>{copying ? "Copying message…" : "Copy message text"}</button>
        <p className="mt-1 text-muted">Copy includes text only. Once requested, a clipboard write cannot be canceled here.</p>
        {copyStatus && unchanged && <p role="status" className="mt-1">{copyStatus}</p>}
        <RetryRequestEvidence message={user} />
      </div>
      <p className="mt-2 text-muted">{user.delivery === "submitted" || user.delivery === "unconfirmed" || user.delivery === "stopped"
        ? "The earlier provider outcome may be unknown. The action may check an existing send rather than start a new one; it cannot guarantee nothing already happened."
        : "The action may request another attempt. It cannot guarantee that an earlier provider or tool action did not already happen."}</p>
      {!unchanged && <p role="alert" className="mt-2 text-danger">The conversation changed after review. Close this review and inspect the latest request again; nothing was retried from this panel.</p>}
      {submitted && <p role="status" className="mt-2">Confirmation sent to the retry control. A request or status check is not yet confirmed; watch the conversation before taking another action.</p>}
      {unavailable && <p className="mt-2 text-muted">{halted ? "Emergency stop is on." : "A response is in progress."} Confirmation is unavailable.</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50" disabled={!unchanged || unavailable || submitted} onClick={confirm}>Confirm retry or status check</button>
        <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setReview(null)}>Close review</button>
      </div>
    </section>}
  </div>;
}
