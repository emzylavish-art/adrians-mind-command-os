import { useEffect, useId, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ListEnd, ListOrdered, X } from "lucide-react";
import { CUE_LIMIT, CUE_TEXT_LIMIT, hasCueAttachments, type CuedMessage } from "@/lib/mind/message-cue";
import { QueueRemovalReview } from "./queue-removal-review";
export { queueRemovalMatches } from "./queue-removal-review";
export { ComposerHoldToQueueButton } from "./composer-hold-to-queue-button";
export { isQueueChordKey } from "./composer-hold-to-queue";
import { QueueTransferPanel } from "./queue-transfer-panel";
import type { QueueTransferBinding } from "@/lib/mind/queue-transfer";
import { ModalOverlay } from "./modal-overlay";
import "./composer-queue.css";

export function ComposerQueue({ title, scopeToken, items, description, canQueue, canRestore, onQueue, onRemove, onMove, onEdit, onEditStart, onRestore, onPause, deviceTransfer, renderFollowUp }: {
  title: string;
  scopeToken: string;
  items: CuedMessage[];
  description: string;
  canQueue: boolean;
  canRestore: boolean;
  onQueue?: () => void;
  onRemove: (expected: CuedMessage) => boolean;
  onMove: (id: string, offset: -1 | 1) => boolean;
  onEdit: (id: string, text: string) => boolean;
  onEditStart?: (id: string) => void;
  onRestore: (id: string) => boolean;
  onPause?: () => void;
  deviceTransfer?: QueueTransferBinding;
  renderFollowUp?: (item: CuedMessage) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<{ id: string; text: string; original: string; error?: string } | null>(null);
  const [removalReview, setRemovalReview] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [changeError, setChangeError] = useState<string | null>(null);
  const titleId = useId();
  useEffect(() => { setEdit(null); setRestoreError(null); setRemovalReview(null); setChangeError(null); }, [scopeToken]);
  useEffect(() => { if (removalReview && !items.some(item => item.id === removalReview)) { setRemovalReview(null); setChangeError(null); } }, [items, removalReview]);
  const editedItem = edit && items.find(item => item.id === edit.id);
  const label = `${items.filter(item => !item.claimed).length} waiting${items.some(item => item.claimed) ? ", dispatch to check" : ""}`;
  function close() {
    if (removalReview) { setChangeError(removalReview); return; }
    if (edit && edit.text !== edit.original) {
      setEdit({ ...edit, error: "Save or cancel this edit before closing the queue." });
      return;
    }
    setEdit(null);
    setRestoreError(null);
    setChangeError(null);
    setOpen(false);
  }
  return <div className="composer-queue">
    {onQueue && <button type="button" className="queue-add" aria-label="Queue" disabled={!canQueue || items.length >= CUE_LIMIT} onClick={onQueue}>
      <ListEnd size={18} aria-hidden="true" /> Queue
    </button>}
    <button type="button" className={items.length > 0 ? "queue-view queue-view--populated" : "queue-view"} aria-haspopup="dialog"
      aria-label={`Open ${title.toLowerCase()}, ${label}`} onClick={() => setOpen(true)}>
      <ListOrdered size={17} aria-hidden="true" />
      <span className="queue-count" aria-hidden="true">{items.length > 0 ? <>{items.length}<span className="queue-count-suffix"> queued</span></> : items.length}</span>
    </button>
    <span className="sr-only" role="status">{items.length ? `${label} in ${title.toLowerCase()}` : ""}</span>
    {open && <ModalOverlay labelledBy={titleId} onDismiss={close} panelClassName="composer-queue-dialog">
      <div className="queue-sheet">
        <header className="queue-sheet-heading">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="queue-icon" aria-label="Close queue" onClick={close}><X size={18} aria-hidden="true" /></button>
        </header>
        {removalReview && changeError === removalReview && <p role="alert">Cancel the removal review before closing the queue.</p>}
        <p className="queue-description">{description} {items.length} of {CUE_LIMIT} slots used.</p>
        {deviceTransfer && <QueueTransferPanel key={JSON.stringify([deviceTransfer.owner, deviceTransfer.scope])} binding={deviceTransfer} local={items} />}
        {edit && (!editedItem || editedItem.claimed) && <div className="queue-description" role="status">
          <p>This queued item is {editedItem ? "being dispatched" : "no longer available"}. The edit was not saved; copy it if needed before discarding it.</p>
          <textarea aria-label="Unsaved queue edit" readOnly value={edit.text} />
          {edit.error && <p role="alert">{edit.error}</p>}
          <button type="button" className="queue-action" onClick={() => setEdit(null)}>Discard unsaved edit</button>
        </div>}
        {onPause && items.some(item => item.paused === false) && <button type="button" className="queue-action" onClick={onPause}>Hold waiting messages</button>}
        {items.length === 0 ? <p className="queue-empty">The queue is empty.</p> : <ol className="queue-list">
          {items.map((item, index) => <li key={item.id} className="queue-row" data-testid="cued-message">
            <div className="queue-row-header"><span>{index + 1}</span><span>{item.claimed ? "Dispatch started" : item.paused === false ? "Waiting" : "Held for review"}</span></div>
            {hasCueAttachments(item.attachments) && <p className="queue-message">
              Attachments: {[item.attachments?.file?.name, ...(item.attachments?.images.map(image => image.name || "Image") ?? [])].filter(Boolean).join(", ")}
            </p>}
            {item.attachmentsUnavailable && <p className="queue-description">Saved attachments are unavailable. Restore any text to reattach them.</p>}
            {edit?.id === item.id && !item.claimed ? <>
              <textarea autoFocus aria-label={`Edit queued message ${index + 1}`} value={edit.text} maxLength={CUE_TEXT_LIMIT}
                onChange={event => setEdit({ ...edit, text: event.target.value, error: undefined })} />
              {edit.error && <p role="alert" className="queue-description">{edit.error}</p>}
              <div className="queue-actions">
                <button type="button" className="queue-action" disabled={!edit.text.trim() && !hasCueAttachments(item.attachments)} onClick={() => { if (item.text !== edit.original) setEdit({ ...edit, error: "This queued message changed elsewhere. Copy your edit before cancelling; it was not saved." }); else if (onEdit(item.id, edit.text)) setEdit(null); else setEdit({ ...edit, error: "Could not save this edit. Your changes are still here; check browser storage and try again." }); }}>Save edit</button>
                <button type="button" className="queue-action" onClick={() => setEdit(null)}>Cancel edit</button>
              </div>
            </> : <>
              {item.text && <p className="queue-message">{item.text}</p>}
              {restoreError === item.id && <p role="alert" className="queue-description">The message could not be moved. Check the queue and browser storage, then try again.</p>}
              {changeError === item.id && <p role="alert" className="queue-description">The queue change could not be saved. The message is still in the queue; check browser storage and try again.</p>}
              <div className="queue-actions">
                {item.claimed ? <p className="queue-description">{item.planningOperation ? "Check the planning receipt before issuing this request again." : "Check the conversation for this message before sending it again."}</p> : <>
                  <button type="button" className="queue-action" disabled={Boolean(edit || removalReview)} onClick={() => { if (edit || removalReview) return; onPause?.(); onEditStart?.(item.id); setEdit({ id: item.id, text: item.text, original: item.text }); }}>Edit</button>
                  <button type="button" className="queue-action" disabled={!canRestore || (!item.text.trim() && !hasCueAttachments(item.attachments))} onClick={() => { if (onRestore(item.id)) close(); else setRestoreError(item.id); }}>To draft</button>
                  <button type="button" className="queue-icon" aria-label={`Move queued message ${index + 1} up`} disabled={index === 0} onClick={() => setChangeError(onMove(item.id, -1) ? null : item.id)}><ArrowUp size={16} aria-hidden="true" /></button>
                  <button type="button" className="queue-icon" aria-label={`Move queued message ${index + 1} down`} disabled={index === items.length - 1} onClick={() => setChangeError(onMove(item.id, 1) ? null : item.id)}><ArrowDown size={16} aria-hidden="true" /></button>
                </>}
                <QueueRemovalReview key={JSON.stringify([scopeToken, item.id])} item={item} position={index + 1} onRemove={onRemove} editing={Boolean(edit) || Boolean(removalReview && removalReview !== item.id)} onReviewChange={reviewing => { setRemovalReview(reviewing ? item.id : null); setChangeError(null); }} />
              </div>
              {renderFollowUp?.(item)}
            </>}
          </li>)}
        </ol>}
      </div>
    </ModalOverlay>}
  </div>;
}
