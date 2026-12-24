import { useState } from "react";

export type GitReport = {
  repo?: boolean;
  branch?: string;
  status?: string;
  diff?: string;
  untracked?: string;
  log?: string;
  notice?: string;
  error?: string;
};

export function GitReview({ report, busy, needsReview, showAcknowledgement = true, onAcknowledge, onRead, onInit, onCommit, onBranch, onOpen }: { report: GitReport | null; busy: boolean; needsReview: boolean; showAcknowledgement?: boolean; onAcknowledge: () => void; onRead: () => void; onInit: () => void; onCommit: (message: string) => void; onBranch: (name: string) => void; onOpen: (path: string) => void }) {
  const [message, setMessage] = useState("");
  const [branch, setBranch] = useState("");
  const files = `${report?.status || ""}\n${report?.untracked || ""}`.split("\n").flatMap((line) => {
    const path = line.trim().replace(/^[A-Z?]{1,2}\s+/, "");
    return path && path !== line.trim() && !path.startsWith("##") ? [path] : [];
  });
  return (
    <div className="space-y-2 rounded-panel border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={onRead} className="min-h-10 rounded-panel border border-line px-3 text-sm disabled:opacity-50">Read Git</button>
        <button type="button" disabled={busy || needsReview} onClick={onInit} className="min-h-10 rounded-panel border border-line px-3 text-sm disabled:opacity-50">Start local Git</button>
        <span className="text-xs text-muted">{report?.branch ? `Branch ${report.branch}` : "No branch read yet"}</span>
      </div>
      <form className="flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); onCommit(message); }}>
        <input value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Local commit message" aria-label="Local commit message" className="min-h-10 min-w-40 flex-1 rounded-panel border border-line bg-transparent px-3 text-sm" />
        <button type="submit" disabled={busy || needsReview || !message.trim()} className="min-h-10 rounded-panel bg-accent px-3 text-sm font-semibold text-accent-ink disabled:opacity-50">Commit locally</button>
      </form>
      <form className="flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); onBranch(branch); }}>
        <input value={branch} onChange={(event) => setBranch(event.target.value)} placeholder="local-branch" aria-label="Local branch name" className="min-h-10 min-w-40 flex-1 rounded-panel border border-line bg-transparent px-3 text-sm" />
        <button type="submit" disabled={busy || needsReview || !branch.trim()} className="min-h-10 rounded-panel border border-line px-3 text-sm disabled:opacity-50">Create local branch</button>
      </form>
      <p className="text-xs text-muted">{report?.notice || report?.error || "Read Git only inspects the workspace. Commit and branch controls make local changes; these controls do not push or deploy."}</p>
      {needsReview ? <div className="rounded-panel border border-warning p-3 text-sm" role="status"><p>The previous Git mutation outcome is unconfirmed. Read Git and review its history before repeating an action.</p>{showAcknowledgement && <button type="button" disabled={busy} onClick={onAcknowledge} className="mt-2 min-h-11 rounded-panel border border-line px-3 disabled:opacity-50">I understand the Git outcome is unconfirmed</button>}</div> : null}
      {files.length ? <div className="flex flex-wrap gap-2">{files.map((path) => <button key={path} type="button" onClick={() => onOpen(path)} className="min-h-10 max-w-full break-all rounded-panel border border-line px-2 text-left text-xs">{path}</button>)}</div> : null}
      {report?.status ? <pre className="whitespace-pre-wrap font-mono text-xs [overflow-wrap:anywhere]">{report.status}</pre> : null}
      {report?.untracked ? <pre className="whitespace-pre-wrap font-mono text-xs text-muted [overflow-wrap:anywhere]">{report.untracked}</pre> : null}
      {report?.diff ? <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-mono text-xs [overflow-wrap:anywhere]">{report.diff}</pre> : null}
      {report?.log ? <pre className="whitespace-pre-wrap font-mono text-xs text-muted [overflow-wrap:anywhere]">{report.log}</pre> : null}
    </div>
  );
}
