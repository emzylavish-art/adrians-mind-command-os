export function StagedTextActions({
  name,
  label = "Staged:",
  onExport,
  onRemove,
}: {
  name: string;
  label?: string;
  onExport: (format: "txt" | "pdf" | "copy" | "code") => void;
  onRemove?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted" data-testid="staged-long-text-actions">
      <span>{label} {name}. Send includes the full text.</span>
      <button type="button" className="min-h-9 text-accent" onClick={() => onExport("txt")}>TXT</button>
      <button type="button" className="min-h-9 text-accent" onClick={() => onExport("pdf")}>PDF</button>
      <button type="button" className="min-h-9 text-accent" onClick={() => onExport("copy")}>Copy</button>
      <button type="button" className="min-h-9 text-accent" onClick={() => onExport("code")}>Code</button>
      {onRemove ? <button type="button" className="min-h-9 text-accent" onClick={onRemove}>Remove</button> : null}
    </div>
  );
}

export function NotionPreviewPanel({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <section aria-label="Notion result" className="mx-auto w-full max-w-3xl rounded-panel border border-line bg-surface p-3">
      <div className="flex items-center justify-between">
        <strong>Notion preview</strong>
        <button type="button" className="min-h-11 px-2" onClick={onDismiss}>Dismiss</button>
      </div>
      <p className="text-sm text-muted">Visible here only. Copy any passage you want to include in your next message.</p>
      <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words">{text}</pre>
    </section>
  );
}

export function ChatRailStatusDetails({
  agentActivity,
  recentTasks,
}: {
  agentActivity: { label: string; live: boolean; percent: number; total: number; step: number; detail: string };
  recentTasks: Array<{ id: string; label: string; result: string }>;
}) {
  return (
    <>
      <p className="mt-2 text-xs text-muted">{agentActivity.label}</p>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-2">
        <div className={`h-full ${agentActivity.live ? "bg-accent" : agentActivity.percent > 0 ? "bg-muted" : "bg-transparent"}`} style={{ width: `${agentActivity.percent}%` }} />
      </div>
      <p className="mt-2 text-xs text-muted">
        {agentActivity.total === 0 ? agentActivity.detail : `Step ${agentActivity.step} of ${agentActivity.total}: ${agentActivity.detail} Progress counts finished steps, including unsuccessful ones.`}
      </p>
      <section className="glass-panel mt-3 rounded-panel p-3 text-sm" data-testid="recent-tasks">
        <p className="font-semibold">Recent workspace activity</p>
        <p className="mt-1 text-xs text-muted">Recent audit entries across this workspace, not just this chat.</p>
        {recentTasks.length === 0 && <p className="mt-2 text-xs text-muted">No recent workspace activity is recorded.</p>}
        {recentTasks.length > 0 && <ul className="mt-2 max-h-60 space-y-2 overflow-y-auto" tabIndex={0} aria-label="Recent workspace activity results">
          {recentTasks.map((task) => (
            <li key={task.id} className="min-w-0 text-xs [overflow-wrap:anywhere]">
              <span className="block font-medium">{task.label}</span>
              <span className="block text-muted">{task.result}</span>
            </li>
          ))}
        </ul>}
      </section>
    </>
  );
}

export function ChatConnectionsRail({
  connectedServices,
  systemStatus,
}: {
  connectedServices: Array<{ name: string; state: string; tone: string }>;
  systemStatus: { rows: Array<{ name: string; state: string; ok: boolean }> };
}) {
  const visibleServices = connectedServices.filter((item) => item.tone === "ok" || item.name === "MCP" || item.name === "Notion");
  if (!visibleServices.length && !systemStatus.rows.some((row) => row.ok)) return null;
  return (
    <details className="rail-pack">
      <summary>Connections</summary>
      <section className="glass-panel rounded-panel p-3 text-sm" data-testid="connected-services-rail">
        <p className="font-semibold">Service status</p>
        <ul className="mt-2 space-y-2">
          {visibleServices.map((item) => (
            <li key={item.name} className="flex min-w-0 items-center justify-between gap-2 break-words text-xs">
              <span>{item.name}</span>
              <span className={item.tone === "ok" ? "text-ok" : item.tone === "danger" ? "text-danger" : "text-muted"}>{item.state}</span>
            </li>
          ))}
        </ul>
      </section>
      {systemStatus.rows.some((row) => row.ok) && <section className="glass-panel rounded-panel p-3 text-sm" data-testid="system-status-rail">
        <p className="font-semibold">System Status</p>
        <ul className="mt-2 space-y-2">
          {systemStatus.rows.filter((row) => row.ok).map((row) => (
            <li key={row.name} className="flex items-center justify-between gap-2 text-xs">
              <span>{row.name}</span>
              <span className={row.ok ? "text-ok" : "text-muted"}>{row.state}</span>
            </li>
          ))}
        </ul>
      </section>}
    </details>
  );
}
