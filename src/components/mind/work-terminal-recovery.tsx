import { useEffect, useState } from "react";

import { terminalRecoveryRegistry, type TerminalRecovery } from "./work-terminal-registry";
export { terminalRecoveryRegistry } from "./work-terminal-registry";

export function useTerminalRecovery(owner: string): TerminalRecovery | null {
  const [record, setRecord] = useState<TerminalRecovery | null>(() => terminalRecoveryRegistry.get(owner));
  useEffect(() => terminalRecoveryRegistry.subscribe(owner, setRecord), [owner]);
  return record?.owner === owner ? record : null;
}

export function WorkTerminalRecovery({ record, onAcknowledge }: { record: TerminalRecovery; onAcknowledge: () => void }) {
  return <section className="rounded-panel border border-warning p-3 text-sm" aria-label="Terminal request recovery">
    <h3 className="font-semibold">{record.phase === "review" ? "Earlier terminal request needs review" : record.phase === "approval" ? "Approval awaiting review" : "Terminal request in progress"}</h3>
    <p className="mt-1 text-xs text-muted">{record.note}</p>
    <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
      <div><dt className="font-semibold">Work project</dt><dd className="break-all">{record.project || "No project selected"}</dd></div>
      <div><dt className="font-semibold">Runtime</dt><dd>{record.hosted === undefined ? "Not reported" : record.hosted ? "Hosted workspace" : "Paired computer"}</dd></div>
      <div className="sm:col-span-2"><dt className="font-semibold">Requested command</dt><dd className="break-all"><code>{record.command}</code></dd></div>
      <div className="sm:col-span-2"><dt className="font-semibold">Approval reference</dt><dd className="break-all">{record.reference || "Not reported"}</dd></div>
    </dl>
    <p className="mt-2 text-xs text-muted">This browser-page record does not survive a reload and does not establish what happened in the runtime. No approval token is shown or stored here.</p>
    {record.phase === "review" && <>
      <p className="mt-1 text-xs text-muted">Check runtime history or pending approvals before issuing the command again. Acknowledging does not cancel or reconcile the earlier request.</p>
      <button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3" onClick={onAcknowledge}>I checked; allow another terminal request</button>
    </>}
  </section>;
}
