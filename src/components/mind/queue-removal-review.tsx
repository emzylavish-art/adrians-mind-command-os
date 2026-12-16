import { useRef, useState } from "react";
import type { CuedMessage } from "@/lib/mind/message-cue";

/** Compare the content and dispatch identity, not the derived display-only paused state. */
export function queueRemovalMatches(expected: CuedMessage, current: CuedMessage | undefined) {
  if (!current) return false;
  return expected.id === current.id && expected.text === current.text
    && Boolean(expected.claimed) === Boolean(current.claimed)
    && expected.planningOperation === current.planningOperation
    && Boolean(expected.attachmentsUnavailable) === Boolean(current.attachmentsUnavailable)
    && JSON.stringify(expected.attachments ?? null) === JSON.stringify(current.attachments ?? null);
}

/** The review exposes attached text separately, without embedding image data in markup. */
function QueueRemovalAttachments({ item }: { item: CuedMessage }) {
  const file = item.attachments?.file;
  const images = item.attachments?.images ?? [];
  if (!file && !images.length && !item.attachmentsUnavailable) return null;
  return <div>
    <p><strong>Attachments in this queue item</strong></p>
    {file && <details>
      <summary>Attached text file: {file.name}</summary>
      {file.source && <p>Saved source: {file.source.name}, revision {file.source.revision}</p>}
      <p>This preview contains the attached text and may include sensitive information.</p>
      <pre className="queue-message" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "12rem", overflowY: "auto" }}>{file.text || "(Empty text file)"}</pre>
    </details>}
    {images.length > 0 && <div>
      <p>{images.length} attached {images.length === 1 ? "image" : "images"}; image content is not previewed here.</p>
      <ul>{images.map((image, index) => <li key={index}>{image.name || `Image ${index + 1}`}{image.mime ? ` (${image.mime})` : ""}</li>)}</ul>
    </div>}
    {item.attachmentsUnavailable && <p>Some saved attachments were unavailable. Their contents cannot be reviewed here.</p>}
  </div>;
}

type Props = {
  item: CuedMessage;
  position: number;
  onRemove: (expected: CuedMessage) => boolean;
  onReviewChange: (reviewing: boolean) => void;
  editing: boolean;
};

/** A review is scoped to a snapshot; it is not a cancellation of already dispatched work. */
export function QueueRemovalReview({ item, position, onRemove, onReviewChange, editing }: Props) {
  const [review, setReview] = useState<CuedMessage | null>(null);
  const [error, setError] = useState("");
  const confirming = useRef(false);
  const stale = review !== null && !queueRemovalMatches(review, item);
  function cancel() {
    setReview(null);
    setError("");
    onReviewChange(false);
  }
  function begin() {
    // A detached snapshot prevents a later in-place mutation from changing what was reviewed.
    const snapshot = structuredClone(item);
    setReview(snapshot);
    setError("");
    onReviewChange(true);
  }
  function confirm() {
    if (!review || stale || confirming.current) return;
    confirming.current = true;
    try {
      if (onRemove(review)) cancel();
      else setError("The item changed or the queue could not be saved. Nothing was confirmed removed; review the current queue and try again.");
    } finally {
      confirming.current = false;
    }
  }
  if (!review) return <button type="button" className="queue-action" disabled={editing} aria-label={item.claimed ? `Review dismissal of queued message ${position}` : `Review removal of queued message ${position}`} onClick={begin}>{item.claimed ? "Review dismiss" : "Review removal"}</button>;
  return <section aria-label={`Review queued message ${position}`} className="queue-description">
    <p><strong>{review.claimed ? "Dismiss dispatch notice?" : "Remove this queued message?"}</strong></p>
    {review.claimed ? <p>This only dismisses the local notice. It does not cancel or verify a dispatched request. Check the conversation or planning receipt before sending again.</p> : <p>This removes the saved message and any attached content from this queue. It does not send the message. A waiting message may dispatch while this review is open; check its current state before confirming.</p>}
    {review.text && <pre className="queue-message" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "12rem", overflowY: "auto" }}>{review.text}</pre>}
    <QueueRemovalAttachments item={review} />
    {stale && <p role="alert">This message or its dispatch state changed. Cancel this review and check the current item before trying again.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="queue-actions">
      <button type="button" className="queue-action" disabled={stale || editing} onClick={confirm}>{review.claimed ? "Dismiss notice" : "Remove message"}</button>
      <button type="button" className="queue-action" onClick={cancel}>Cancel review</button>
    </div>
  </section>;
}
