import { createFileRoute, Link } from "@tanstack/react-router";
import { FrontierObservatory } from "@/components/mind/frontier-observatory";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { useMindWorkspace } from "@/lib/mind/use-mind-workspace";

export const Route = createFileRoute("/frontier")({
  component: FrontierPage,
  head: () => ({
    meta: [
      { title: "Adrian's Mind · Frontier Intelligence" },
      { name: "theme-color", content: "#080d14" },
      { name: "description", content: "Read-only local knowledge graph, digital twin simulator, predictive signals, decision council, and universal timeline." },
    ],
  }),
});

function FrontierPage() {
  const { user, isPending, error } = useCurrentUserState();
  const { ws, setWs, ready } = useMindWorkspace(
    user?.id ?? null,
    user?.emailVerified ? user.primaryEmail : null,
    isPending || Boolean(error),
  );

  if (error) {
    return (
      <main role="alert" className="min-h-screen bg-bg p-6 text-fg">
        <p className="text-sm">{error}</p>
        <button type="button" onClick={() => window.location.reload()} className="mt-3 rounded-panel border border-line px-4 py-2 text-sm">
          Retry verification
        </button>
      </main>
    );
  }

  if (isPending || !ready) {
    return (
      <main className="min-h-screen os-frontier-bg p-6 text-fg">
        <div className="mx-auto max-w-6xl space-y-4">
          <Link to="/" className="inline-flex min-h-10 items-center rounded-xl border border-line bg-surface px-4 text-xs font-medium">
            ← Back to Command
          </Link>
          <div className="space-y-3" role="status" aria-label="Loading Frontier Intelligence Observatory">
            <div className="os-skeleton h-12 w-full" />
            <div className="os-skeleton h-28 w-full" />
            <div className="grid gap-3 md:grid-cols-3">
              <div className="os-skeleton h-32" />
              <div className="os-skeleton h-32" />
              <div className="os-skeleton h-32" />
            </div>
            <p className="text-xs text-muted">Loading local workspace intelligence…</p>
          </div>
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="min-h-screen os-frontier-bg p-6 text-fg">
        <div className="mx-auto max-w-3xl os-glass-card p-6 space-y-3">
          <h1 className="text-lg font-bold">Frontier Intelligence Observatory</h1>
          <p className="text-sm text-muted">Sign in to inspect your private knowledge graph, Digital Twin, Workflow DAG, Model Arena, and Scientific Spine.</p>
          <Link to="/login" className="inline-flex min-h-11 items-center text-accent underline text-sm font-medium">
            Sign in to open your Frontier Intelligence Observatory
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen os-frontier-bg text-fg">
      <div className="mx-auto max-w-6xl px-4 py-6 md:px-6">
        <FrontierObservatory ws={ws} setWs={setWs} ownerId={user.id} />
      </div>
    </main>
  );
}
