import { useEffect, useState } from "react";
import { gitRecoveryRegistry, type GitRecovery } from "./work-git-registry";
export { gitRecoveryRegistry } from "./work-git-registry";

export function useGitRecovery(owner: string): GitRecovery | null {
  const [record, setRecord] = useState<GitRecovery | null>(() => gitRecoveryRegistry.get(owner));
  useEffect(() => gitRecoveryRegistry.subscribe(owner, setRecord), [owner]);
  return record?.owner === owner ? record : null;
}

export function WorkGitRecovery({ record, onAcknowledge }: { record: GitRecovery; onAcknowledge: () => void }) {
  const operation = record.operation === "git-init" ? "Initialize local Git" : record.operation === "git-commit" ? "Create local commit" : "Create local branch";
  return <section className="rounded-panel border border-warning p-3 text-sm" aria-label="Git mutation recovery">
    <h3 className="font-semibold">{record.phase === "pending" ? "Git mutation in progress" : "Earlier Git mutation needs review"}</h3>
    <p className="mt-1 text-xs text-muted">{record.note}</p>
    <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
      <div><dt className="font-semibold">Requested action</dt><dd>{operation}</dd></div>
      <div><dt className="font-semibold">Work project</dt><dd className="break-all">{record.project || "No project selected"}</dd></div>
    </dl>
    <p className="mt-2 text-xs text-muted">This page-session record does not survive reload and is not a Git or server receipt. It stores neither the commit message nor branch name.</p>
    {record.phase === "pending" ? <p className="mt-1 text-xs text-muted">Wait for the request to settle before starting another Git mutation.</p> : <>
      <p className="mt-1 text-xs text-muted">Read Git and check the correct workspace and history before repeating an action. Acknowledging does not cancel or reconcile the earlier request.</p>
      <button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3" onClick={onAcknowledge}>I checked; allow another Git mutation</button>
    </>}
  </section>;
}
