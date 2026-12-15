import { createFileRoute } from "@tanstack/react-router";
import { MemoryManagerView } from "@/components/mind/memory-manager";
import { OsShellRail } from "@/components/mind/os-shell-rail";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { useMindWorkspace } from "@/lib/mind/use-mind-workspace";

export const Route = createFileRoute("/memory")({ component: MemoryPage });

function MemoryPage() {
  const { user, isPending, error } = useCurrentUserState();
  const { ws, setWs, ready } = useMindWorkspace(user?.id ?? null, user?.emailVerified ? user.primaryEmail : null, isPending || Boolean(error));

  if (error) return <main role="alert" className="p-6">{error} <button onClick={() => window.location.reload()}>Retry verification</button></main>;
  if (isPending || !ready) {
    return (
      <main className="min-h-screen bg-bg text-fg">
        <div className="mx-auto max-w-5xl px-4 py-4 md:px-6 space-y-4" role="status" aria-label="Loading memory workspace">
          <OsShellRail active="memory" />
          <div className="os-skeleton h-28 w-full" />
          <div className="os-skeleton h-36 w-full" />
          <div className="grid gap-2 md:grid-cols-2">
            <div className="os-skeleton h-24 w-full" />
            <div className="os-skeleton h-24 w-full" />
          </div>
        </div>
      </main>
    );
  }

  if (!user) {
    return <main className="min-h-screen bg-bg p-6 text-fg"><a href="/login" className="min-h-11 text-accent">Sign in to manage saved memory</a></main>;
  }

  return (
    <main className="min-h-screen bg-bg text-fg">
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
