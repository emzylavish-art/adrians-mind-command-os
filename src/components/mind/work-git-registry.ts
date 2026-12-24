export type GitMutation = "git-init" | "git-commit" | "git-branch";
export type GitRecovery = { owner: string; lease: number; project: string | null; operation: GitMutation; phase: "pending" | "review"; note: string };
type Listener = (record: GitRecovery | null) => void;

/** Owner-scoped, page-lifetime coordination; never a durable server receipt. */
export class GitRecoveryRegistry {
  private records = new Map<string, GitRecovery>();
  private listeners = new Map<string, Set<Listener>>();
  private nextLease = 0;

  get(owner: string): GitRecovery | null { return this.records.get(owner) ?? null; }
  subscribe(owner: string, listener: Listener): () => void {
    const listeners = this.listeners.get(owner) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(owner, listeners);
    listener(this.get(owner));
    return () => { listeners.delete(listener); if (!listeners.size) this.listeners.delete(owner); };
  }
  private notify(owner: string) {
    for (const listener of this.listeners.get(owner) ?? []) {
      try { listener(this.get(owner)); } catch { /* A view cannot release a mutation guard. */ }
    }
  }
  begin(owner: string, project: string | null, operation: GitMutation): number | null {
    if (this.records.has(owner)) return null;
    const lease = ++this.nextLease;
    this.records.set(owner, { owner, lease, project, operation, phase: "pending", note: "The request may already have reached the workspace. Its outcome is not yet confirmed." });
    this.notify(owner);
    return lease;
  }
  review(owner: string, lease: number, note: string): boolean {
    const record = this.get(owner);
    if (!record || record.lease !== lease) return false;
    this.records.set(owner, { ...record, phase: "review", note });
    this.notify(owner);
    return true;
  }
  finish(owner: string, lease: number): boolean {
    const record = this.get(owner);
    if (!record || record.lease !== lease || record.phase !== "pending") return false;
    this.records.delete(owner);
    this.notify(owner);
    return true;
  }
  acknowledge(owner: string, lease: number): boolean {
    const record = this.get(owner);
    if (!record || record.lease !== lease || record.phase !== "review") return false;
    this.records.delete(owner);
    this.notify(owner);
    return true;
  }
}
export const gitRecoveryRegistry = new GitRecoveryRegistry();
