import { useState } from "react";
import type { TextComparison, TextVersion } from "./intelligence-version-review";

type Props = { fileId: string; before: TextVersion; after: TextVersion; comparison: TextComparison };

/** Stable output lets the review invalidate if either source or its metadata changes. */
export function artifactComparisonSnapshot({ fileId, before, after, comparison }: Props): string {
  return JSON.stringify({
    kind: "intelligence-stored-text-comparison",
    version: 1,
    description: "Comparison of two stored text snapshots in the order selected; not a comparison of original files or a semantic diff.",
    limitations: [
      "The two selections do not imply chronological order.",
      "Matching leading and trailing lines are counted but not included.",
      "The intervening regions can contain unchanged lines and may contain sensitive text.",
      "Partial extraction and original-file completeness are not independently verified.",
    ],
    artifactId: fileId,
    first: { selection: before.key, name: before.label, recordedAt: before.at, recordedBytes: before.bytes, partial: before.partial },
    second: { selection: after.key, name: after.label, recordedAt: after.at, recordedBytes: after.bytes, partial: after.partial },
    identicalText: comparison.equal,
    matchingLeadingLines: comparison.prefixLines,
    matchingTrailingLines: comparison.suffixLines,
    firstDifferingRegion: comparison.beforeFull,
    secondDifferingRegion: comparison.afterFull,
  }, null, 2);
}

/** The export omits shared lines, so bind the review to both complete sources. */
export function artifactComparisonBinding({ fileId, before, after }: Props): string {
  return JSON.stringify([fileId, before, after]);
}

/** The browser may reject or postpone a requested download; it is not a save receipt. */
export function requestArtifactComparisonDownload(snapshot: string): boolean {
  let url: string | undefined;
  let anchor: HTMLAnchorElement | undefined;
  try {
    url = URL.createObjectURL(new Blob([snapshot], { type: "application/json;charset=utf-8" }));
    anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "intelligence-text-comparison.json";
    document.body.appendChild(anchor);
    anchor.click();
    return true;
  } catch {
    return false;
  } finally {
    anchor?.remove();
    if (url) {
      const pendingUrl = url;
      window.setTimeout(() => URL.revokeObjectURL(pendingUrl), 1000);
    }
  }
}

export function IntelligenceComparisonExport(props: Props) {
  const current = artifactComparisonSnapshot(props);
  const binding = artifactComparisonBinding(props);
  const [reviewed, setReviewed] = useState<{ snapshot: string; binding: string } | null>(null);
  const [status, setStatus] = useState("");
  const changed = reviewed !== null && (current !== reviewed.snapshot || binding !== reviewed.binding);

  function startReview() {
    setReviewed({ snapshot: current, binding });
    setStatus("");
  }
  function requestDownload() {
    if (!reviewed || changed) return;
    setStatus(requestArtifactComparisonDownload(reviewed.snapshot)
      ? "Download requested. Check browser downloads; this is not an original document."
      : "The download could not be requested. The stored texts remain available in the workspace.");
  }
  function closeReview() {
    setReviewed(null);
    setStatus("");
  }

  return <div className="mt-3 text-xs">
    {!reviewed ? <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={startReview}>Review comparison download</button> : <section aria-label="Review comparison download" className="rounded-panel border border-line p-3">
      <h4 className="font-semibold">Review comparison download</h4>
      <p className="mt-1 text-muted">The JSON contains the complete differing regions, even when the screen preview is truncated, along with artifact and version identifiers, names, timestamps and partial-text flags. It can contain private text.</p>
      <p className="mt-1 text-muted">Selections are in the order chosen, not necessarily chronological. Unchanged leading and trailing lines and original file bytes are not included. It does not verify extraction completeness.</p>
      <label className="mt-2 block font-semibold">JSON preview {reviewed.snapshot.length > 6000 ? `(first 6000 of ${reviewed.snapshot.length} characters)` : "(complete)"}
        <textarea readOnly rows={8} value={reviewed.snapshot.slice(0, 6000)} className="mt-1 w-full rounded-panel border border-line bg-bg p-2 font-mono text-xs text-fg" />
      </label>
      <p className="mt-1 text-muted">The download includes the full comparison, not only this preview. Select preview text manually if download is unavailable.</p>
      {(props.before.partial || props.after.partial) && <p className="mt-1 text-warning">At least one selected extraction is marked partial; the download cannot represent the complete original document.</p>}
      {changed && <p role="alert" className="mt-1 text-warning">The selections or stored text changed after this review opened. Close and review again; no stale download was requested.</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={changed} onClick={requestDownload} className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50">Download comparison JSON</button>
        <button type="button" onClick={closeReview} className="min-h-11 rounded-panel border border-line px-3">Close export review</button>
      </div>
      {status && !changed && <p role="status" className="mt-1">{status}</p>}
    </section>}
  </div>;
}
