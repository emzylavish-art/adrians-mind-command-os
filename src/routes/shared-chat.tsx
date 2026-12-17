import { createFileRoute, Link } from "@tanstack/react-router";
import { MessageSquare, ShieldCheck, WifiOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SharedText } from "@/lib/mind/chat-share";
import { shareRequest } from "@/lib/mind/chat-share-client";
import {
  consumePendingShareToken,
  readShareTokenFromHash,
  stashPendingShareToken,
} from "@/lib/mind/shared-chat-link";
import "./shared-chat.css";

type Phase = "checking" | "empty" | "loading" | "error" | "ready";

export const Route = createFileRoute("/shared-chat")({
  component: SharedConversation,
  head: () => ({
    meta: [
      { title: "Shared conversation · Adrian's Mind OS" },
      {
        name: "description",
        content: "Read a conversation shared from Adrian's Mind OS.",
      },
      { name: "theme-color", content: "#070b16" },
      // Shared transcripts are private text: keep them out of search indexes.
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
});

/**
 * Public read-only reader for shared conversation links.
 *
 * The share token lives in the URL fragment and never reaches a server. A
 * reader who must sign in first carries it across the login round-trip through
 * a one-shot sessionStorage handoff (see shared-chat-link.ts), so returning
 * from /login reopens the same conversation without asking for the link again.
 *
 * Shared text clears whenever the tab is hidden or the page unloads, and is
 * re-opened from the fragment when the tab becomes visible again.
 */
function SharedConversation() {
  const [phase, setPhase] = useState<Phase>("checking");
  const [text, setText] = useState<SharedText | null>(null);
  const [error, setError] = useState("");
  const [authRequired, setAuthRequired] = useState(false);
  const revision = useRef(0);
  const alertRef = useRef<HTMLDivElement>(null);

  const open = useCallback(async (token: string) => {
    const current = ++revision.current;
    setPhase("loading");
    setError("");
    setAuthRequired(false);
    try {
      const result = await shareRequest({ action: "open", token });
      if (revision.current !== current) return;
      const shared = (result?.text ?? null) as SharedText | null;
      if (!shared || !Array.isArray(shared.messages)) {
        throw new Error("This link did not return a conversation.");
      }
      setText(shared);
      setPhase("ready");
    } catch (caught) {
      if (revision.current !== current) return;
      const message =
        caught instanceof Error
          ? caught.message
          : "The shared link request could not be confirmed.";
      setError(message);
      setAuthRequired(/^Sign in\b/.test(message));
      setPhase("error");
    }
  }, []);

  useEffect(() => {
    // One-shot handoff from the login round-trip: put the token back into the
    // fragment so a refresh keeps working, then open it.
    const fromHash = readShareTokenFromHash(window.location.hash);
    const token =
      fromHash ??
      ((): string | null => {
        const pending = consumePendingShareToken(window.sessionStorage);
        if (!pending) return null;
        window.history.replaceState(
          window.history.state,
          "",
          window.location.pathname + window.location.search + "#" + pending,
        );
        return pending;
      })();
    if (!token) {
      setPhase("empty");
    } else {
      void open(token);
    }

    // A cleared fragment empties the reader; a replaced fragment opens the new
    // share without a reload.
    const onHashChange = () => {
      const next = readShareTokenFromHash(window.location.hash);
      if (next) {
        void open(next);
        return;
      }
      revision.current++;
      setText(null);
      setError("");
      setAuthRequired(false);
      setPhase("empty");
    };
    // Privacy invariant from the original reader: shared text is not rendered
    // while the tab is hidden. Returning to the tab re-opens it from the
    // fragment rather than leaving an empty screen.
    const clearWhileHidden = () => {
      if (!document.hidden) return;
      revision.current++;
      setText(null);
      setError("");
      setAuthRequired(false);
      setPhase("checking");
    };
    const reopenWhenVisible = () => {
      if (document.hidden) return;
      const next = readShareTokenFromHash(window.location.hash);
      if (next) void open(next);
      else setPhase((prev) => (prev === "checking" ? "empty" : prev));
    };
    const onPageHide = () => {
      revision.current++;
      setText(null);
      setPhase("checking");
    };
    const onVisibilityChange = () => {
      clearWhileHidden();
      reopenWhenVisible();
    };
    window.addEventListener("hashchange", onHashChange);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", reopenWhenVisible);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", reopenWhenVisible);
    };
  }, [open]);

  // Move focus to the error so keyboard and screen-reader readers land on it.
  useEffect(() => {
    if (phase === "error") alertRef.current?.focus();
  }, [phase]);

  function signInReturningToShare() {
    const token = readShareTokenFromHash(window.location.hash);
    if (token) stashPendingShareToken(window.sessionStorage, token);
    window.location.assign("/login?next=" + encodeURIComponent("/shared-chat"));
  }

  const messageCount = text?.messages.length ?? 0;

  return (
    <main className="min-h-screen bg-bg text-fg" data-share-reader="true">
      <div className="mx-auto flex min-h-screen max-w-3xl flex-col px-4 py-7 sm:px-6 sm:py-10">
        <header className="flex flex-wrap items-center gap-3">
          <img
            src="/brand/logo-mark.jpg"
            alt=""
            width={40}
            height={40}
            className="size-10 rounded-xl"
          />
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
              Adrian&apos;s Mind OS
            </p>
            <h1 className="font-display text-base font-bold leading-tight">
              Shared conversation
            </h1>
          </div>
          <Link
            to="/"
            className="ml-auto inline-flex min-h-11 items-center justify-center rounded-panel border border-line bg-surface px-4 text-sm font-semibold text-fg transition-colors hover:bg-surface-2"
          >
            Open workspace
          </Link>
        </header>

        <div className="mt-6 flex-1">
          {phase === "checking" || phase === "loading" ? (
            <section
              role="status"
              aria-live="polite"
              aria-label="Opening shared conversation"
              className="rounded-panel border border-line bg-surface p-5 sm:p-7"
            >
              <p className="text-sm text-muted">Opening the shared conversation…</p>
              <div className="mt-4 space-y-3" aria-hidden="true">
                <div className="os-skeleton h-7 w-2/3" />
                <div className="os-skeleton h-4 w-full" />
                <div className="os-skeleton h-4 w-5/6" />
                <div className="os-skeleton h-4 w-4/6" />
              </div>
            </section>
          ) : null}

          {phase === "empty" ? (
            <section className="rounded-panel border border-line bg-surface p-6 text-center sm:p-8">
              <span
                aria-hidden="true"
                className="os-chat-hero-orb mx-auto size-14 rounded-2xl"
              >
                <MessageSquare className="size-6" />
              </span>
              <h2 className="mt-4 font-display text-xl font-bold">
                No share code in this address
              </h2>
              <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
                Shared links carry a code after the <code>#</code> in the
                address bar. If a link brought you here, paste the whole address
                again — or ask whoever sent it to copy the link once more.
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                <Link
                  to="/"
                  className="inline-flex min-h-11 items-center justify-center rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink"
                >
                  Open workspace
                </Link>
                <Link
                  to="/login"
                  search={{ next: "/shared-chat" }}
                  className="inline-flex min-h-11 items-center justify-center rounded-panel border border-line px-4 text-sm font-semibold text-fg transition-colors hover:bg-surface-2"
                >
                  Sign in
                </Link>
              </div>
            </section>
          ) : null}

          {phase === "error" ? (
            <div
              ref={alertRef}
              tabIndex={-1}
              role="alert"
              className="rounded-panel border border-danger/45 bg-danger/10 p-6 outline-none sm:p-8"
            >
              <div className="flex items-start gap-3">
                <WifiOff
                  className="mt-0.5 size-5 shrink-0 text-danger"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <h2 className="font-display text-lg font-bold">
                    {authRequired
                      ? "Sign in to read this share"
                      : "This link could not be opened"}
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted">
                    {error}
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {authRequired ? (
                      <button
                        type="button"
                        onClick={signInReturningToShare}
                        className="inline-flex min-h-11 items-center justify-center rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink transition-opacity hover:opacity-95"
                      >
                        Sign in and return
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          const token = readShareTokenFromHash(
                            window.location.hash,
                          );
                          if (token) void open(token);
                        }}
                        className="inline-flex min-h-11 items-center justify-center rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink transition-opacity hover:opacity-95"
                      >
                        Try again
                      </button>
                    )}
                    <Link
                      to="/"
                      className="inline-flex min-h-11 items-center justify-center rounded-panel border border-line bg-surface px-4 text-sm font-semibold text-fg transition-colors hover:bg-surface-2"
                    >
                      Open workspace
                    </Link>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {phase === "ready" && text ? (
            <article className="rounded-panel border border-line bg-surface p-5 sm:p-7">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-2 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
                  <ShieldCheck className="size-3" aria-hidden="true" />
                  Read-only copy
                </span>
                <span className="text-xs text-muted">
                  {messageCount} {messageCount === 1 ? "message" : "messages"}
                </span>
              </div>
              <h2 className="mt-3 font-display text-2xl font-bold leading-snug break-words">
                {text.title || "Shared conversation"}
              </h2>
              <ol className="mt-5 space-y-4">
                {text.messages.map((message, index) => (
                  <li
                    key={index}
                    className={
                      message.role === "user"
                        ? "rounded-panel border border-line bg-surface-2 px-4 py-3"
                        : "rounded-panel border border-line/60 px-4 py-3"
                    }
                  >
                    <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                      {message.role === "user" ? "You" : "Adrian"}
                    </p>
                    <p className="mt-1.5 text-sm leading-relaxed whitespace-pre-wrap break-words">
                      {message.text}
                    </p>
                  </li>
                ))}
              </ol>
              <p className="mt-5 rounded-panel border border-line bg-surface-2 px-4 py-3 text-xs leading-relaxed text-muted">
                This is a saved copy. The person who shared it can revoke the
                link at any time; copies other readers already saved cannot be
                recalled.
              </p>
            </article>
          ) : null}
        </div>

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5 text-xs text-muted">
          <p>Adrian&apos;s Mind OS · shared links are read-only</p>
          <div className="flex gap-2">
            <Link
              to="/login"
              search={{ next: "/shared-chat" }}
              className="inline-flex min-h-11 items-center rounded-panel px-3 font-medium underline-offset-4 hover:text-fg hover:underline"
            >
              Sign in
            </Link>
            <Link
              to="/"
              className="inline-flex min-h-11 items-center rounded-panel px-3 font-medium underline-offset-4 hover:text-fg hover:underline"
            >
              Home
            </Link>
          </div>
        </footer>
      </div>
    </main>
  );
}
