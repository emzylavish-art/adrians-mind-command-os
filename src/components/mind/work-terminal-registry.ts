type Phase = "requesting" | "approval" | "executing" | "review";
export type TerminalRecovery = {
  owner: string;
  lease: number;
  project: string | null;
  command: string;
  phase: Phase;
  reference?: string;
  hosted?: boolean;
  note: string;
};
type Listener = (record: TerminalRecovery | null) => void;

/** Per-page owner-scoped coordination; this is not a durable server receipt. */
export class TerminalRecoveryRegistry {
  private records = new Map<string, TerminalRecovery>();
  private listeners = new Map<string, Set<Listener>>();
  private nextLease = 0;

  get(owner: string): TerminalRecovery | null { return this.records.get(owner) ?? null; }
  subscribe(owner: string, listener: Listener): () => void {
    const listeners = this.listeners.get(owner) ?? new Set<Listener>();
    listeners.add(listener); this.listeners.set(owner, listeners); listener(this.get(owner));
    return () => { listeners.delete(listener); if (!listeners.size) this.listeners.delete(owner); };
  }
  private notify(owner: string) {
    for (const listener of this.listeners.get(owner) ?? []) {
      try { listener(this.get(owner)); } catch { /* A view cannot release an operation guard. */ }
    }
  }
  begin(owner: string, project: string | null, command: string): number | null {
    if (this.records.has(owner)) return null;
    const lease = ++this.nextLease;
    this.records.set(owner, { owner, lease, project, command, phase: "requesting", note: "Approval request is in flight; it may already have reached the runtime." });
    this.notify(owner); return lease;
  }
  private change(owner: string, lease: number, update: Partial<TerminalRecovery>): boolean {
    const current = this.get(owner);
    if (!current || current.lease !== lease) return false;
    this.records.set(owner, { ...current, ...update }); this.notify(owner); return true;
  }
  approval(owner: string, lease: number, reference: string, hosted: boolean): boolean {
    if (this.get(owner)?.phase !== "requesting") return false;
    return this.change(owner, lease, { phase: "approval", reference, hosted, note: "An approval was reported. It may remain pending if this view is closed." });
  }
  execute(owner: string, lease: number): boolean {
    if (this.get(owner)?.phase !== "approval") return false;
    return this.change(owner, lease, { phase: "executing", note: "Approval submitted; command outcome is not yet confirmed." });
  }
  review(owner: string, lease: number, note: string): boolean {
    return this.change(owner, lease, { phase: "review", note });
  }
  finish(owner: string, lease: number): boolean {
    const current = this.get(owner);
    if (!current || current.lease !== lease) return false;
    this.records.delete(owner); this.notify(owner); return true;
  }
  acknowledge(owner: string, lease: number): boolean {
    if (this.get(owner)?.phase !== "review") return false;
    return this.finish(owner, lease);
  }
  leave(owner: string, lease: number | null) {
    const current = this.get(owner);
    if (current?.phase === "approval" && current.lease === lease) this.review(owner, current.lease, "The approval view closed. The approval may still be pending in the runtime.");
  }
}

export const terminalRecoveryRegistry = new TerminalRecoveryRegistry();
