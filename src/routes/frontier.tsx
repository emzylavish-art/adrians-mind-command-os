import { createFileRoute, Link } from "@tanstack/react-router";
import { FrontierObservatory } from "@/components/mind/frontier-observatory";
import { OsShellRail } from "@/components/mind/os-shell-rail";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { useMindWorkspace } from "@/lib/mind/use-mind-workspace";
import "@/styles/mind-os-phase4.css";

const FRONTIER_CAPABILITIES = [
  "Knowledge Graph",
  "Digital Twin",
  "Workflow DAG",
  "Model Arena",
  "Scientific Spine",
] as const;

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
      <main role="alert" className="os-frontier-bg mind-p4-stage min-h-screen text-fg">
        <div className="mx-auto max-w-6xl px-4 py-4 md:px-6 space-y-6">
          <OsShellRail active="frontier" />
          <section className="mind-p4-gate-card mx-auto max-w-lg p-6 space-y-4">
            <p className="mind-p4-eyebrow">Private Observatory</p>
            <p className="text-sm">{error}</p>
            <div className="flex flex-wrap gap-2.5">
              <button type="button" onClick={() => window.location.reload()} className="mind-p4-cta-violet">
                Retry verification
              </button>
              <Link to="/" className="mind-p4-cta-ghost">
                Back to Chat
              </Link>
            </div>
          </section>
        </div>
      </main>
    );
  }

  if (isPending || !ready) {
    return (
      <main className="os-frontier-bg mind-p4-stage min-h-screen text-fg">
        <div className="mx-auto max-w-6xl px-4 py-4 md:px-6 space-y-5">
          <OsShellRail active="frontier" />
          <div className="space-y-3" role="status" aria-label="Loading Frontier Intelligence Observatory">
            <div className="os-skeleton h-12 w-full rounded-2xl" />
            <div className="os-skeleton h-28 w-full rounded-2xl" />
            <div className="grid gap-3 md:grid-cols-3">
              <div className="os-skeleton h-32 rounded-2xl" />
              <div className="os-skeleton h-32 rounded-2xl" />
              <div className="os-skeleton h-32 rounded-2xl" />
            </div>
            <p className="text-xs text-muted">Loading local workspace intelligence…</p>
          </div>
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="os-frontier-bg mind-p4-stage mind-p4-grid min-h-screen text-fg">
        <div className="mx-auto max-w-6xl px-4 py-4 md:px-6 space-y-6">
          <OsShellRail active="frontier" />
          <div className="flex min-h-[calc(100dvh-10rem)] items-center justify-center px-1 py-6">
            <section className="mind-p4-gate-card w-full max-w-2xl p-7 sm:p-9 space-y-5" aria-labelledby="frontier-gate-title">
              <div className="flex items-start gap-4">
                <div className="mind-p4-emblem-tile" aria-hidden="true">
                  <svg viewBox="0 0 24 24" className="size-7 text-cyan-300" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 2 4 6.5v11L12 22l8-4.5v-11L12 2Z" />
                    <path d="M12 22V12" />
                    <path d="m20 6.5-8 5.5-8-5.5" />
                  </svg>
                </div>
                <div className="min-w-0">
                  <p className="mind-p4-eyebrow">PRIVATE OBSERVATORY</p>
                  <h1 id="frontier-gate-title" className="mt-1.5 text-2xl font-bold tracking-tight sm:text-3xl">
                    Frontier Intelligence Observatory
                  </h1>
                </div>
              </div>
              <p className="text-sm leading-relaxed text-muted sm:text-[15px]">
                Sign in to inspect your private knowledge graph, Digital Twin, Workflow DAG, Model Arena, and Scientific Spine.
              </p>
              <ul className="flex flex-wrap gap-2" aria-label="Observatory capabilities">
                {FRONTIER_CAPABILITIES.map((label) => (
                  <li key={label} className="mind-p4-pill">
                    {label}
                  </li>
                ))}
              </ul>
              <div className="flex flex-col gap-2.5 pt-1 sm:flex-row sm:items-center">
                <Link to="/login" className="mind-p4-cta-violet w-full sm:w-auto">
                  Sign in to open your Frontier Intelligence Observatory
                </Link>
                <Link to="/" className="mind-p4-cta-ghost w-full sm:w-auto">
                  Back to Chat
                </Link>
              </div>
            </section>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="mind-p4-stage min-h-screen text-fg">
      <div className="mx-auto max-w-6xl px-4 py-6 md:px-6">
        <FrontierObservatory ws={ws} setWs={setWs} ownerId={user.id} />
      </div>
    </main>
  );
}
