import type { Workspace } from "@/lib/mind/types";

type PermissionKey =
  | "list_projects"
  | "list_chats"
  | "search_notes"
  | "search_files"
  | "list_project_tasks"
  | "list_agents"
  | "list_schedules"
  | "research_web";

const PERMISSIONS: { id: PermissionKey; title: string; detail: string }[] = [
  { id: "list_projects", title: "Read projects", detail: "Allow the Agent to list projects already included in the authorized conversation context." },
  { id: "list_chats", title: "Read conversation titles", detail: "Allow the local workspace tool to list conversation titles. Message contents are not included." },
  { id: "search_notes", title: "Search saved notes", detail: "Allow the Agent to search notes already selected by the conversation memory policy." },
  { id: "search_files", title: "Search authorized files", detail: "Allow bounded search of files already included in the authorized project context." },
  { id: "list_project_tasks", title: "Read Build tasks", detail: "Allow the Agent to list task titles and todo/doing/done status from authorized projects." },
  { id: "list_agents", title: "Read Agent inventory", detail: "Allow safe Agent name, role and description summaries. Private instructions and knowledge remain hidden." },
  { id: "list_schedules", title: "Read Schedule inventory", detail: "Allow schedule names, enabled state, next-run time and last status. Instructions and execution controls remain hidden." },
  { id: "research_web", title: "Search the web with Research", detail: "Allow a bounded search query to be sent to the account's configured Research provider. Search limits and dispatch-budget checks still apply." },
];

export function ToolPermissionSettings({ workspace, onChange, halted }: {
  workspace: Workspace;
  onChange: (next: Workspace) => void;
  halted: boolean;
}) {
  const permissions = workspace.toolPermissions ?? {};
  const change = (id: PermissionKey, enabled: boolean) => {
    onChange({
      ...workspace,
      toolPermissions: { ...permissions, [id]: enabled },
    });
  };

  return (
    <section className="page-shell space-y-4" aria-labelledby="tool-permission-settings-title">
      <header className="page-hero card-texture space-y-2">
        <h2 id="tool-permission-settings-title" className="font-display text-2xl font-bold">Tool permissions</h2>
        <p className="max-w-3xl text-sm text-muted">
          Choose which read capabilities Adrian's Agent may use in this workspace. Turning a capability off blocks its execution; enabling it does not grant permission to write, delete, publish, control a device, or bypass a separate approval.
        </p>
        {halted && <p role="status" className="rounded-panel border border-line bg-surface-2 p-3 text-sm">Emergency stop is active. Agent and provider operations remain stopped regardless of these settings.</p>}
      </header>
      <div className="grid gap-3">
        {PERMISSIONS.map(permission => {
          const enabled = permissions[permission.id] !== false;
          return (
            <label key={permission.id} className="settings-card flex min-h-16 items-start justify-between gap-4 rounded-panel border border-line p-4">
              <span className="min-w-0 space-y-1">
                <span className="block text-sm font-semibold">{permission.title}</span>
                <span className="block text-sm text-muted">{permission.detail}</span>
                <span className="block text-xs text-muted">{enabled ? "Allowed" : "Blocked"}</span>
              </span>
              <input
                type="checkbox"
                aria-label={permission.title}
                checked={enabled}
                onChange={event => change(permission.id, event.target.checked)}
                className="mt-1 size-5 shrink-0 accent-current"
              />
            </label>
          );
        })}
      </div>
      <p className="text-xs text-muted">These choices are saved with workspace settings and reconciled across signed-in devices. A missing choice defaults to allowed for compatibility with existing workspaces. Provider requests still require configured credentials, budget, rate limits and a clear stop state.</p>
    </section>
  );
}
