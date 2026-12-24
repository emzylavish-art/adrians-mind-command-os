import { useId, useMemo, useState } from "react";
import { IntelligenceComparisonExport } from "./intelligence-comparison-export";
import type { LocalFile } from "@/lib/mind/types";

export type TextVersion = { key: string; label: string; text: string; partial: boolean; at: string; bytes: number };
export type TextComparison = { equal: boolean; prefixLines: number; suffixLines: number; beforeLines: number; afterLines: number; before: string; after: string; beforeTruncated: boolean; afterTruncated: boolean; beforeFull: string; afterFull: string };
const PREVIEW_LIMIT = 8000;

/** Versions are read-only snapshots; ambiguous duplicate IDs are never silently selected. */
export function artifactTextVersions(file: LocalFile): TextVersion[] | null {
  const ids = new Set<string>();
  const previous: TextVersion[] = [];
  for (const version of file.versions ?? []) {
    if (!version.versionId || ids.has(version.versionId)) return null;
    ids.add(version.versionId);
    previous.push({ key: JSON.stringify(["previous", version.versionId]), label: version.name || "Unnamed previous version", text: version.text, partial: Boolean(version.partial), at: version.at, bytes: version.bytes });
  }
  return [{ key: JSON.stringify(["current"]), label: file.name || "Unnamed current version", text: file.text, partial: Boolean(file.partial || file.document?.partial), at: file.updatedAt || file.createdAt, bytes: file.bytes }, ...previous];
}

/** A bounded contiguous-change view, not a semantic diff or a proof of document completeness. */
export function compareArtifactText(before: string, after: string): TextComparison {
  const left = before.split("\n"), right = after.split("\n");
  let prefix = 0, suffix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix++;
  while (suffix < left.length - prefix && suffix < right.length - prefix && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) suffix++;
  const removed = left.slice(prefix, left.length - suffix), added = right.slice(prefix, right.length - suffix);
  const removedText = removed.join("\n"), addedText = added.join("\n");
  return {
    equal: before === after,
    prefixLines: prefix,
    suffixLines: suffix,
    beforeLines: removed.length,
    afterLines: added.length,
    beforeFull: removedText,
    afterFull: addedText,
    before: removedText.slice(0, PREVIEW_LIMIT),
    after: addedText.slice(0, PREVIEW_LIMIT),
    beforeTruncated: removedText.length > PREVIEW_LIMIT,
    afterTruncated: addedText.length > PREVIEW_LIMIT,
  };
}

function versionDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : date.toLocaleString();
}

function VersionMetadata({ version }: { version: TextVersion }) {
  return <p className="text-xs text-muted">
    {versionDate(version.at)} · {version.bytes.toLocaleString()} recorded bytes · {version.partial ? "Partial extracted text" : "Completeness not independently verified"}
  </p>;
}

export function IntelligenceVersionReview({ file }: { file: LocalFile }) {
  const versions = useMemo(() => artifactTextVersions(file), [file]);
  const [beforeKey, setBeforeKey] = useState(() => versions?.[1]?.key ?? "");
  const [afterKey, setAfterKey] = useState(() => versions?.[0]?.key ?? "");
  const beforeId = useId(), afterId = useId();
  const before = versions?.find(version => version.key === beforeKey);
  const after = versions?.find(version => version.key === afterKey);
  const comparison = useMemo(() => before && after ? compareArtifactText(before.text, after.text) : null, [before?.text, after?.text]);

  if (!file.versions?.length) return null;
  if (!versions) return <p role="status" className="mt-3 text-xs text-warning">Saved version identifiers are ambiguous. Comparison is unavailable; no version was changed.</p>;
  return <details className="mt-3 rounded-panel border border-line p-3 text-sm">
    <summary className="min-h-11 cursor-pointer content-center font-semibold">Compare saved text versions ({versions.length})</summary>
    <p className="text-xs text-muted">Review text already stored in this workspace. This does not restore a version, read the original file, contact a provider or prove document completeness.</p>
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      <div>
        <label htmlFor={beforeId} className="block text-xs font-semibold">First selection</label>
        <select id={beforeId} value={beforeKey} onChange={event => setBeforeKey(event.target.value)} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-2 text-fg">
          {versions.map((version, index) => <option key={version.key} value={version.key}>{index === 0 ? "Current" : `Previous ${index}`} · {version.label}</option>)}
        </select>
        {before && <VersionMetadata version={before} />}
      </div>
      <div>
        <label htmlFor={afterId} className="block text-xs font-semibold">Second selection</label>
        <select id={afterId} value={afterKey} onChange={event => setAfterKey(event.target.value)} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-2 text-fg">
          {versions.map((version, index) => <option key={version.key} value={version.key}>{index === 0 ? "Current" : `Previous ${index}`} · {version.label}</option>)}
        </select>
        {after && <VersionMetadata version={after} />}
      </div>
    </div>
    {!before || !after ? <p role="status" className="mt-3 text-xs text-warning">A selected version is no longer available. Choose both versions again; nothing was changed.</p> : comparison && <section className="mt-3" aria-label="Saved text comparison">
      {(before.partial || after.partial) && <p className="text-xs text-warning">At least one text extraction is marked partial. Differences do not represent the complete original documents.</p>}
      <p className="mt-2 text-xs text-muted">The view compares the first and last identical lines and shows the entire intervening region, not individual edits. It updates when stored text changes.</p>
      {comparison.equal ? <p role="status" className="mt-2">The selected stored text is identical. This does not compare original files or metadata.</p> : <>
        <p className="mt-2 text-xs text-muted">{comparison.prefixLines} matching leading lines · {comparison.suffixLines} matching trailing lines.</p>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-semibold">First differing region · {comparison.beforeLines} lines{comparison.beforeTruncated ? ` · first ${PREVIEW_LIMIT} characters only` : ""}
            <textarea readOnly value={comparison.before} rows={9} className="mt-1 w-full rounded-panel border border-line bg-bg p-2 font-mono text-xs text-fg" />
          </label>
          <label className="block text-xs font-semibold">Second differing region · {comparison.afterLines} lines{comparison.afterTruncated ? ` · first ${PREVIEW_LIMIT} characters only` : ""}
            <textarea readOnly value={comparison.after} rows={9} className="mt-1 w-full rounded-panel border border-line bg-bg p-2 font-mono text-xs text-fg" />
          </label>
        </div>
        {(comparison.beforeTruncated || comparison.afterTruncated) && <p role="status" className="mt-1 text-xs text-warning">A differing region is truncated in this comparison. Review the full stored texts before drawing conclusions.</p>}
      </>}
      <IntelligenceComparisonExport fileId={file.id} before={before} after={after} comparison={comparison} />
    </section>}
  </details>;
}
