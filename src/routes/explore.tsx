import { AccountPreferencesProvider } from "@/components/mind/account-preferences-context";
import { OsShellRail } from "@/components/mind/os-shell-rail";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PersonaDirectoryView } from "@/components/mind/persona-directory";
import { emptyWorkspace, loadWorkspaceForAccount } from "@/lib/mind/workspace";
import type { Workspace } from "@/lib/mind/types";
import { useCurrentUserState } from "@/lib/auth/use-current-user";

export const Route = createFileRoute("/explore")({ component: ExplorePage });

function ExplorePage() {
  const { user, isPending } = useCurrentUserState();
  const ownerId = user?.id ?? null;
  const verifiedEmail = user?.emailVerified ? user.primaryEmail : null;
  const [ws, setWs] = useState<Workspace>(emptyWorkspace);
  const [loadedOwner, setLoadedOwner] = useState<string | null>(null);

  useEffect(() => {
    if (!ownerId) { setWs(emptyWorkspace()); setLoadedOwner(null); return; }
    try {
      setWs(loadWorkspaceForAccount(localStorage, ownerId, verifiedEmail));
    } catch {
      setWs(emptyWorkspace());
    }
    setLoadedOwner(ownerId);
  }, [ownerId, verifiedEmail]);

  if (isPending || !ownerId || loadedOwner !== ownerId) {
    return (
      <main className="min-h-screen bg-bg text-fg">
        <div className="mx-auto max-w-6xl px-4 py-4 md:px-6 space-y-4" role="status" aria-label="Loading personas">
          <OsShellRail active="explore" />
          {!isPending && !ownerId ? (
            <div className="os-glass-card p-6 space-y-3">
              <h1 className="text-2xl font-bold">Explore</h1>
              <p className="text-sm text-muted">Sign in from Chat to open your account’s personas.</p>
              <Link to="/" className="inline-flex min-h-10 items-center rounded-xl border border-line px-4 text-sm">
                Back to Chat
              </Link>
            </div>
          ) : (
            <>
              <div className="os-skeleton h-20 w-full" />
              <div className="grid gap-3 md:grid-cols-3">
                <div className="os-skeleton h-40 w-full" />
                <div className="os-skeleton h-40 w-full" />
                <div className="os-skeleton h-40 w-full" />
              </div>
            </>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-bg text-fg">
      <div className="mx-auto max-w-6xl px-4 py-4 md:px-6">
        <div className="mb-5">
          <OsShellRail active="explore" />
        </div>
        <div className="mb-4 flex items-center gap-3">
          <img src="/brand/logo-mark.jpg" alt="" width={32} height={32} className="size-8 rounded-lg" />
          <div>
            <h1 className="text-3xl font-bold">Explore</h1>
            <p className="text-sm text-muted">Filter local templates, save one, then open it in Chat. Nothing here starts a remote bot.</p>
          </div>
        </div>
        <AccountPreferencesProvider ownerId={ownerId}>
        <PersonaDirectoryView
          ws={ws}
          setWs={setWs}
          ownerId={ownerId}
        />
        </AccountPreferencesProvider>
      </div>
    </main>
  );
}
