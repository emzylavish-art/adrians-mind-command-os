import { AccountPreferencesProvider } from "@/components/mind/account-preferences-context";
import { OsShellRail } from "@/components/mind/os-shell-rail";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PersonaDirectoryView } from "@/components/mind/persona-directory";
import { emptyWorkspace, loadWorkspaceForAccount } from "@/lib/mind/workspace";
import type { Workspace } from "@/lib/mind/types";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import "@/styles/mind-os-phase4.css";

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
      <main className="mind-p4-stage mind-p4-grid min-h-screen text-fg">
        <div className="mx-auto max-w-6xl px-4 py-4 md:px-6 space-y-6" role="status" aria-label="Loading personas">
          <OsShellRail active="explore" />
          {!isPending && !ownerId ? (
            <div className="flex min-h-[calc(100dvh-10rem)] items-center justify-center px-1 py-6">
              <section className="mind-p4-gate-card w-full max-w-md p-7 text-center sm:p-8" aria-labelledby="explore-gate-title">
                <div className="mind-p4-emblem-tile mx-auto mb-5" aria-hidden="true">
                  <img
                    src="/assets/adrian-a-crystal.webp"
                    alt=""
                    width={40}
                    height={40}
                    loading="eager"
                    decoding="sync"
                    onError={(event) => {
                      event.currentTarget.style.display = "none";
                    }}
                  />
                </div>
                <p className="mind-p4-eyebrow">Guest Mode</p>
                <h1 id="explore-gate-title" className="mt-2 text-2xl font-bold tracking-tight">Explore</h1>
                <p className="mt-2.5 text-sm leading-relaxed text-muted">
                  Sign in from Chat to open your account&apos;s personas.
                </p>
                <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
                  <Link to="/login" className="mind-p4-cta-violet w-full sm:w-auto">
                    Sign in from Chat
                  </Link>
                  <Link to="/" className="mind-p4-cta-ghost w-full sm:w-auto">
                    Back to Chat
                  </Link>
                </div>
              </section>
            </div>
          ) : (
            <>
              <div className="os-skeleton h-20 w-full rounded-2xl" />
              <div className="grid gap-3 md:grid-cols-3">
                <div className="os-skeleton h-40 w-full rounded-2xl" />
                <div className="os-skeleton h-40 w-full rounded-2xl" />
                <div className="os-skeleton h-40 w-full rounded-2xl" />
              </div>
            </>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="mind-p4-stage min-h-screen text-fg">
      <div className="mx-auto max-w-6xl px-4 py-4 md:px-6">
        <div className="mb-5">
          <OsShellRail active="explore" />
        </div>
        <div className="mb-5 flex items-center gap-3">
          <div className="mind-p4-emblem-tile size-11 rounded-xl" aria-hidden="true">
            <img
              src="/assets/adrian-a-crystal.webp"
              alt=""
              width={28}
              height={28}
              loading="eager"
              decoding="sync"
              className="size-7 object-contain"
              onError={(event) => {
                event.currentTarget.style.display = "none";
              }}
            />
          </div>
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Explore</h1>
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
