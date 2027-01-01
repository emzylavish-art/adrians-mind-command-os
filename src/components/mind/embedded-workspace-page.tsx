import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { embeddedWorkspaceSearch } from "@/lib/mind/app-location";
import "@/styles/mind-os-phase4.css";

export function EmbeddedWorkspacePage({ title, src, workspace }: { title: string; src: string; workspace?: string }) {
  const { user, isPending, error } = useCurrentUserState();
  const returnTo = `/${embeddedWorkspaceSearch(workspace ?? "")}#mind-workspace`;
  return (
    <main aria-label={title} className="mind-p4-stage flex h-dvh min-h-0 flex-col text-fg">
      <header className="mind-p4-evolved-header flex min-h-14 shrink-0 flex-nowrap items-center justify-between gap-x-4 px-4">
        <a href={returnTo} className="inline-flex min-h-11 shrink-0 items-center text-sm font-medium text-muted underline-offset-4 hover:text-fg hover:underline focus-visible:outline-2">Back to workspace</a>
        <h1 className="truncate text-sm font-semibold">{title}</h1>
      </header>
      {isPending ? <p className="p-4 text-sm text-muted" role="status">Verifying your account…</p>
        : error ? <p className="p-4 text-sm text-danger" role="alert">{error}</p>
        : <iframe key={JSON.stringify([user?.id, user?.sessionEpoch])} title={title} src={src} className="min-h-0 w-full flex-1 border-0 bg-bg" />}
    </main>
  );
}
