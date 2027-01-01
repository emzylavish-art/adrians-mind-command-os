import { createFileRoute, Link } from "@tanstack/react-router";
import { MemoryManagerView } from "@/components/mind/memory-manager";
import { OsShellRail } from "@/components/mind/os-shell-rail";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { useMindWorkspace } from "@/lib/mind/use-mind-workspace";
import "@/styles/mind-os-phase4.css";

export const Route = createFileRoute("/memory")({ component: MemoryPage });

function MemoryPage() {
  const { user, isPending, error } = useCurrentUserState();
  const { ws, setWs, ready } = useMindWorkspace(user?.id ?? null, user?.emailVerified ? user.primaryEmail : null, isPending || Boolean(error));

  if (error) {
    return (
      <main role="alert" className="mind-p4-stage min-h-screen text-fg">
        <div className="mx-auto max-w-5xl px-4 py-4 md:px-6 space-y-6">
          <OsShellRail active="memory" />
          <section className="mind-p4-gate-card mx-auto max-w-lg p-6 space-y-4">
            <p className="text-sm">{error}</p>
            <button type="button" className="mind-p4-cta-violet" onClick={() => window.location.reload()}>
              Retry verification
            </button>
          </section>
        </div>
      </main>
    );
  }

  if (isPending || !ready) {
    return (
      <main className="mind-p4-stage min-h-screen text-fg">
        <div className="mx-auto max-w-5xl px-4 py-4 md:px-6 space-y-4" role="status" aria-label="Loading memory workspace">
          <OsShellRail active="memory" />
          <div className="os-skeleton h-28 w-full rounded-2xl" />
          <div className="os-skeleton h-36 w-full rounded-2xl" />
          <div className="grid gap-2 md:grid-cols-2">
            <div className="os-skeleton h-24 w-full rounded-2xl" />
            <div className="os-skeleton h-24 w-full rounded-2xl" />
          </div>
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="mind-p4-stage mind-p4-grid min-h-screen text-fg">
        <div className="mx-auto max-w-6xl px-4 py-4 md:px-6 space-y-6">
          <OsShellRail active="memory" />
          <div className="flex min-h-[calc(100dvh-10rem)] items-center justify-center px-1 py-6">
            <section className="mind-p4-gate-card w-full max-w-md p-7 text-center sm:p-8" aria-labelledby="memory-gate-title">
              <div className="mind-p4-emblem-tile mx-auto mb-5" aria-hidden="true">
                <svg viewBox="0 0 24 24" className="size-7 text-violet-300" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="5" y="11" width="14" height="10" rx="2.5" />
                  <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                  <path d="M12 15.5v2" />
                </svg>
              </div>
              <p className="mind-p4-eyebrow">Protected Memory</p>
              <h1 id="memory-gate-title" className="mt-2 text-2xl font-bold tracking-tight">Memory</h1>
              <p className="mt-2.5 text-sm leading-relaxed text-fg">
                Sign in to manage saved memory
              </p>
              <p className="mt-2 text-xs leading-relaxed text-muted">
                Memory defaults to Off in Guest mode.
              </p>
              <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
                <Link to="/login" className="mind-p4-cta-violet w-full sm:w-auto">
                  Sign in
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
      <div className="mx-auto max-w-4xl px-4 py-4 md:px-6">
        <div className="mb-5">
          <OsShellRail active="memory" />
        </div>
        <MemoryManagerView
          key={user.id}
          ws={ws}
          setWs={setWs}
        />
      </div>
    </main>
  );
}
