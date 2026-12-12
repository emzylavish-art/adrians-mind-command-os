import { Database, Lock, Shield } from "lucide-react";

export function EmergencyStopPanel({ halted, onToggle }: { halted: boolean; onToggle: () => void }) {
  return <section className="flex flex-col gap-3 rounded-panel border border-accent/40 bg-surface p-4 md:flex-row md:items-center">
    <Shield className="size-8 shrink-0 text-accent" />
    <div className="min-w-0 flex-1">
      <p className="font-semibold">Protected actions require your approval.</p>
      <p className="text-sm text-muted">Deletes, replacements, and governance changes ask even in Automatic mode. Stop blocks them.</p>
    </div>
    <button type="button" className="inline-flex min-h-11 w-full items-center justify-center rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink md:w-auto" onClick={onToggle}>
      {halted ? "Clear stop" : "Emergency stop"}
    </button>
    <div className="grid grid-cols-3 gap-2 text-center text-xs text-muted">
      <span className="rounded-panel border border-line px-2 py-2"><Lock className="mx-auto mb-1 size-4 text-accent" />Owner control</span>
      <span className="rounded-panel border border-line px-2 py-2"><Database className="mx-auto mb-1 size-4 text-info" />Data isolation</span>
      <span className="rounded-panel border border-line px-2 py-2"><Shield className="mx-auto mb-1 size-4 text-ok" />Safe by default</span>
    </div>
  </section>;
}

export function NotionPreviewPanel({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return <section aria-label="Notion result" className="mx-auto w-full max-w-3xl rounded-panel border border-line bg-surface p-3">
    <div className="flex items-center justify-between">
      <strong>Notion preview</strong>
      <button type="button" className="min-h-11 px-2" onClick={onDismiss}>Dismiss</button>
    </div>
    <p className="text-sm text-muted">Visible here only. Copy any passage you want to include in your next message.</p>
    <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words">{text}</pre>
  </section>;
}
