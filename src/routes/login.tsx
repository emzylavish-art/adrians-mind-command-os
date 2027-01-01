import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { createFileRoute, isRedirect, Link } from "@tanstack/react-router";
import {
  getSupabaseAuthUser,
  signInWithPassword,
  signUpWithPassword,
  startOAuth,
} from "@/lib/supabase/actions";
import { safeRedirectPath } from "@/lib/supabase/safe-redirect";
import { oauthAuthorizeTarget } from "@/lib/supabase/oauth-redirect";
import { authEnabled, authClient, signIn } from "@/lib/auth/client";
import { emailAndPasswordEnabled } from "@/lib/auth/email-password";
import {
  emailPasswordGate,
  LOGIN_LAST_OAUTH_PROVIDER_KEY,
  loginCallbackFailureKind,
  loginErrorBannerFromSearch,
  resolveLoginProviderAction,
  type LoginCallbackFailureKind,
  type LoginProviderId,
} from "@/lib/auth/login-providers";
import { resolveLoginEntryView } from "@/lib/auth/login-entry-state";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { SignInGuide } from "@/components/mind/first-steps";
import "@/styles/mind-os-phase4.css";

type LoginSearch = {
  next?: string;
  error?: string;
  mode?: Mode;
  recover?: string;
};

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>): LoginSearch => ({
    next: typeof search.next === "string" ? search.next : undefined,
    error: typeof search.error === "string" ? search.error : undefined,
    mode: search.mode === "sign-up" ? "sign-up" : undefined,
    recover: search.recover === "1" || search.recover === 1 ? "1" : undefined,
  }),
  loader: async () => {
    try {
      return await getSupabaseAuthUser();
    } catch {
      return { checkFailed: true as const, configured: false, user: null, brokerConfigured: false, supabaseOAuthProviders: [] };
    }
  },
  component: LoginEntry,
});

type Mode = "sign-in" | "sign-up";

const inputClassName =
  "mt-1.5 min-h-11 w-full rounded-panel border border-line bg-bg px-3.5 text-[15px] text-fg outline-none transition-[border-color,box-shadow] placeholder:text-muted/60 focus:border-fg/35 focus:ring-2 focus:ring-fg/20 disabled:opacity-60";

function AuthCard({ children }: { children: ReactNode }) {
  return (
    <div
      data-phase4-auth="true"
      className="mind-p4-gate-card w-full max-w-[25rem] p-7 sm:p-8"
    >
      {children}
    </div>
  );
}

function AuthBrand({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <header className="flex flex-col gap-3">
      <div className="mind-p4-emblem-tile size-12 rounded-2xl" aria-hidden="true">
        <img
          src="/assets/adrian-a-crystal.webp"
          alt=""
          width={36}
          height={36}
          loading="eager"
          decoding="sync"
          className="size-9 object-contain"
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
      </div>
      <div>
        <p className="mind-p4-eyebrow">
          Adrian&apos;s Mind OS
        </p>
        <h1 className="mt-1.5 font-display text-[1.75rem] font-bold leading-tight tracking-tight">
          {title}
        </h1>
        {subtitle ? (
          <p className="mt-2 text-sm leading-relaxed text-muted">{subtitle}</p>
        ) : null}
      </div>
    </header>
  );
}

function Spinner({ className = "size-4" }: { className?: string }) {
  return (
    <svg
      className={`animate-spin ${className}`}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="3"
      />
      <path
        className="opacity-90"
        fill="currentColor"
        d="M4 12a8 8 0 018-8V1C5.373 1 1 5.373 1 12h3zm2 5.291A7.962 7.962 0 014 12H1c0 3.042 1.135 5.824 3 7.938l2-2.647z"
      />
    </svg>
  );
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true">
      <path
        fill="currentColor"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        opacity="0.9"
      />
      <path
        fill="currentColor"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        opacity="0.75"
      />
      <path
        fill="currentColor"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        opacity="0.85"
      />
      <path
        fill="currentColor"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        opacity="0.95"
      />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 1.5C6.2 1.5 1.5 6.24 1.5 12.1c0 4.68 2.99 8.65 7.14 10.05.52.1.71-.23.71-.51 0-.25-.01-1.08-.02-1.96-2.9.64-3.52-1.42-3.52-1.42-.47-1.22-1.16-1.55-1.16-1.55-.95-.66.07-.65.07-.65 1.05.08 1.6 1.1 1.6 1.1.93 1.62 2.45 1.15 3.05.88.09-.69.36-1.15.66-1.42-2.32-.27-4.76-1.18-4.76-5.26 0-1.16.4-2.11 1.07-2.86-.11-.27-.46-1.37.1-2.85 0 0 .87-.28 2.85 1.09a9.7 9.7 0 012.6-.36c.88 0 1.77.12 2.6.36 1.97-1.37 2.84-1.09 2.84-1.09.57 1.48.21 2.58.1 2.85.67.75 1.07 1.7 1.07 2.86 0 4.09-2.45 4.98-4.78 5.24.37.33.71.97.71 1.96 0 1.42-.01 2.56-.01 2.91 0 .28.19.62.72.51A10.62 10.62 0 0022.5 12.1C22.5 6.24 17.8 1.5 12 1.5z"
      />
    </svg>
  );
}

function AppleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true">
      <path
        fill="currentColor"
        d="M16.365 1.43c0 1.14-.47 2.2-1.23 2.98-.8.83-2.12 1.47-3.25 1.38-.14-1.1.43-2.27 1.17-3.05.8-.85 2.2-1.47 3.31-1.31zM20.8 17.36c-.55 1.26-.82 1.82-1.53 2.94-1 1.52-2.4 3.41-4.15 3.43-1.55.02-1.95-1.01-4.06-1-2.1.01-2.55 1.02-4.1 1-1.74-.03-3.08-1.72-4.08-3.24C1.04 17.3.1 13.1 1.96 10.3c.93-1.4 2.4-2.28 3.8-2.28 1.5 0 2.45.99 3.69.99 1.2 0 1.93-1 3.72-1 1.27 0 2.61.69 3.54 1.88-3.11 1.7-2.6 6.14.09 7.47z"
      />
    </svg>
  );
}

function XIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true">
      <path
        fill="currentColor"
        d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"
      />
    </svg>
  );
}

const oauthButtons: {
  id: LoginProviderId;
  label: string;
  icon: () => ReactNode;
}[] = [
  { id: "google", label: "Continue with Google", icon: GoogleIcon },
  { id: "github", label: "Continue with GitHub", icon: GitHubIcon },
  { id: "apple", label: "Continue with Apple", icon: AppleIcon },
  { id: "x", label: "Continue with X", icon: XIcon },
];

function LoginEntry() {
  const session = useCurrentUserState();
  const [authenticatorChallenge, setAuthenticatorChallenge] = useState(false);
  const [passwordRecovery, setPasswordRecovery] = useState(false);
  const [recoveryToken, setRecoveryToken] = useState("");
  const search = Route.useSearch();
  const data = Route.useLoaderData();
  const destination = safeRedirectPath(search.next);
  const next = /^\/(?:login|auth)(?:[/?#]|$)/.test(destination) ? "/dashboard" : destination;
  const recoveryConfigured = "accountRecoveryConfigured" in data && data.accountRecoveryConfigured === true;
  useEffect(() => {
    if (!recoveryConfigured) return;
    const readToken = () => {
      const token = new URLSearchParams(window.location.hash.slice(1)).get("reset");
      if (!token || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) return;
      setRecoveryToken(token);
      setPasswordRecovery(true);
    };
    readToken();
    window.addEventListener("hashchange", readToken);
    return () => window.removeEventListener("hashchange", readToken);
  }, [recoveryConfigured, search.recover]);
  useEffect(() => {
    if (recoveryToken) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  }, [recoveryToken]);
  const authenticated = authEnabled ? Boolean(session.user && !session.user.isDevFallback) : Boolean(data.user);
  useEffect(() => {
    if (authenticated && !search.error && !passwordRecovery && !new URLSearchParams(window.location.hash.slice(1)).has("reset")) {
      window.location.replace(next);
    }
  }, [authenticated, next, passwordRecovery, search.error]);

  if (passwordRecovery) return <PasswordRecovery token={recoveryConfigured ? recoveryToken : ""} recoveryConfigured={recoveryConfigured} back={() => {
    setRecoveryToken("");
    setPasswordRecovery(false);
  }} />;
  const entryView = resolveLoginEntryView({
    isPending: session.isPending,
    authenticated,
    sessionError: session.error,
  });
  if (entryView !== "form") {
    return <main className="mind-p4-stage mind-p4-grid grid min-h-screen place-items-center p-4"><AuthCard>
      {entryView === "signed-in" ? <><AuthBrand title="Signed in" subtitle={search.error ? loginErrorBannerFromSearch(search.error) ?? "Your existing session is active." : "Opening your workspace…"} />
        <a className="mt-3 block min-h-11 underline" href={next}>Continue to workspace</a></> :
        <p role="status">Checking your account…</p>}
    </AuthCard></main>;
  }
  return <Login authenticatorChallenge={authenticatorChallenge} setAuthenticatorChallenge={setAuthenticatorChallenge}
    openRecovery={recoveryConfigured ? () => setPasswordRecovery(true) : undefined}
    openResetView={() => setPasswordRecovery(true)}
    sessionError={session.error} retrySession={session.retry} />;
}

function PasswordRecovery({ token, recoveryConfigured = true, back }: { token: string; recoveryConfigured?: boolean; back: () => void }) {
  const [input, setInput] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || done) return;
    if (!recoveryConfigured) {
      setError("Email password recovery is not configured on this instance yet. Sign in with Google, GitHub, or ask the workspace owner to configure recovery email.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = token
        ? await authClient.resetPassword({ token, newPassword: input })
        : await authClient.requestPasswordReset({ email: input.trim() });
      if (result.error || result.data?.status !== true) throw Error(result.error?.message || "Account recovery could not be completed.");
      setDone(true);
      setInput("");
      setMessage(token ? "Password changed. Sign in with your new password."
        : "If this email is eligible for password recovery, check its inbox for a reset link.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Account recovery could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="mind-p4-stage mind-p4-grid grid min-h-screen place-items-center p-4"><AuthCard>
    <AuthBrand
      title={token ? "Set a new password" : "Reset your password"}
      subtitle={token ? "Choose a strong password for your owner account." : "Enter your email to receive a password reset link when email recovery is configured."}
    />
    {!recoveryConfigured && !done && (
      <p role="status" className="mind-p4-pill-amber mt-4 rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed">
        Email recovery is not configured yet on this deployment.
      </p>
    )}
    {!done && <form className="mt-5 grid gap-3.5" onSubmit={submit}>
      <label className="grid gap-1 text-sm">
        <span className="text-[13px] font-medium text-muted">{token ? "New password" : "Email"}</span>
        <input required className={inputClassName} type={token ? "password" : "email"} value={input}
          autoComplete={token ? "new-password" : "email"} minLength={token ? 8 : undefined} maxLength={token ? 128 : 254}
          placeholder={token ? "At least 8 characters" : "you@example.com"}
          disabled={busy} onChange={event => setInput(event.target.value)} />
      </label>
      <button type="submit" className="mind-p4-cta-violet w-full" disabled={busy}>
        {token ? "Change password" : "Send reset link"}
      </button>
    </form>}
    {message && <p role="status" className="mt-3 text-sm text-fg">{message}</p>}
    {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
    <button type="button" className="mt-4 inline-flex min-h-11 items-center text-sm font-medium text-muted underline-offset-4 hover:text-fg hover:underline" disabled={busy} onClick={back}>← Back to Sign in</button>
  </AuthCard></main>;
}

function Login({ authenticatorChallenge, setAuthenticatorChallenge, openRecovery, openResetView, sessionError, retrySession }: {
  authenticatorChallenge: boolean;
  setAuthenticatorChallenge: (pending: boolean) => void;
  openRecovery?: () => void;
  openResetView?: () => void;
  sessionError?: string | null;
  retrySession?: () => void;
}) {
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const next = safeRedirectPath(search.next);
  const supabaseConfigured = Boolean(data.configured);
  const brokerConfigured = Boolean(data.brokerConfigured);
  const supabaseOAuthProviders = data.supabaseOAuthProviders ?? [];
  const [mode, setMode] = useState<Mode>(search.mode ?? "sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [authenticatorCode, setAuthenticatorCode] = useState("");
  const [busy, setBusy] = useState(false);
  // Seed red banner from real /auth/callback ?error= (auth vs server); ignore bare noise.
  const [banner, setBanner] = useState<string | null>(
    () => loginErrorBannerFromSearch(search.error),
  );
  const [bannerKind, setBannerKind] = useState<LoginCallbackFailureKind | null>(
    () => loginCallbackFailureKind(search.error),
  );
  const [info, setInfo] = useState<string | null>(null);

  async function onPasskey() {
    if (busy) return;
    setBusy(true);
    setBanner(null);
    setBannerKind(null);
    try {
      const result = await authClient.signIn.passkey();
      if (result.error) throw Error(result.error.message || "Passkey sign-in did not complete.");
      window.location.assign(next);
    } catch (error) {
      setBanner(error instanceof Error ? error.message : "Passkey sign-in did not complete.");
      setBannerKind("auth_error");
    } finally { setBusy(false); }
  }

  async function onAuthenticatorSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setBanner(null);
    setBannerKind(null);
    try {
      const code = authenticatorCode.trim();
      const result = useRecoveryCode
        ? await authClient.twoFactor.verifyBackupCode({ code })
        : await authClient.twoFactor.verifyTotp({ code });
      if (result.error || !result.data) throw Error(result.error?.message || "Code verification failed.");
      window.location.assign(next);
    } catch (error) {
      setBanner(error instanceof Error ? error.message : "Code verification failed.");
      setBannerKind("auth_error");
    } finally {
      setAuthenticatorCode("");
      setBusy(false);
    }
  }

  // Drop ?error= after mount so a refresh/stale restore does not re-paint the banner.
  useEffect(() => {
    if (typeof window === "undefined" || !search.error) return;
    if (!loginErrorBannerFromSearch(search.error)) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("error")) return;
    url.searchParams.delete("error");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [search.error]);

  async function onPasswordSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setBanner(null);
    setBannerKind(null);
    setInfo(null);
    const gate = emailPasswordGate(supabaseConfigured || emailAndPasswordEnabled);
    if (!gate.ok) {
      setInfo(gate.message);
      setBusy(false);
      return;
    }
    try {
      if (emailAndPasswordEnabled) {
        const name = email.split("@")[0] || "Owner";
        const result =
          mode === "sign-up"
            ? await authClient.signUp.email({ email, password, name })
            : await authClient.signIn.email({ email, password });
        if (result.error) {
          const message = result.error.message || "Sign-in failed.";
          setBanner(
            mode === "sign-in" && /^(INVALID_EMAIL_OR_PASSWORD|INVALID_CREDENTIALS|INVALID_PASSWORD)$/.test(result.error.code ?? "")
              ? "That email and password do not match."
              : message,
          );
          return;
        }
        if (result.data && "twoFactorRedirect" in result.data && result.data.twoFactorRedirect === true) {
          setPassword("");
          setUseRecoveryCode(false);
          setAuthenticatorChallenge(true);
          return;
        }
        window.location.assign(next);
        return;
      }
      const action = mode === "sign-in" ? signInWithPassword : signUpWithPassword;
      const result = await action({
        data: { email, password, next },
      });
      if (result && "ok" in result && result.ok === false) {
        setBanner(result.error);
        setBannerKind("auth_error");
        return;
      }
      if (result && "needsConfirm" in result && result.needsConfirm) {
        setInfo(result.message);
        setMode("sign-in");
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Something went wrong.";
      if (!isRedirect(err)) {
        setBanner(message);
        setBannerKind("auth_error");
      }
    } finally {
      setBusy(false);
    }
  }

  async function onProvider(provider: LoginProviderId) {
    setBusy(true);
    setBanner(null);
    setBannerKind(null);
    setInfo(null);
    try {
      if (typeof window !== "undefined") {
        window.sessionStorage.setItem(LOGIN_LAST_OAUTH_PROVIDER_KEY, provider);
      }
    } catch {
      /* ignore quota / private mode */
    }
    const action = resolveLoginProviderAction(provider, {
      supabaseConfigured,
      betterAuthEnabled: brokerConfigured && authEnabled,
      supabaseOAuthProviders,
    });
    try {
      if (action.kind === "not_configured") {
        setInfo(action.message);
        return;
      }
      if (action.kind === "supabase_oauth") {
        const result = await startOAuth({
          data: { provider: action.provider, next },
        });
        const target = oauthAuthorizeTarget(result);
        if (target) {
          window.location.assign(target);
          return;
        }
        if (result && "ok" in result && result.ok === false) {
          setBanner(result.error);
          setBannerKind("auth_error");
        } else {
          setBanner("Could not start provider sign-in.");
          setBannerKind("auth_error");
        }
        return;
      }
      await signIn(action.providerId, {
        callbackURL: next,
        errorCallbackURL: `/login?next=${encodeURIComponent(next)}`,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Something went wrong.";
      if (!isRedirect(err)) {
        setBanner(message);
        setBannerKind("auth_error");
      }
    } finally {
      setBusy(false);
    }
  }

  function retryLastOauth() {
    let last: string | null = null;
    try {
      last = typeof window !== "undefined"
        ? window.sessionStorage.getItem(LOGIN_LAST_OAUTH_PROVIDER_KEY)
        : null;
    } catch {
      last = null;
    }
    const allowed: LoginProviderId[] = ["google", "github", "apple", "x"];
    if (last && (allowed as string[]).includes(last)) {
      void onProvider(last as LoginProviderId);
      return;
    }
    setBanner(null);
    setBannerKind(null);
  }

  return (
    <main className="mind-p4-stage mind-p4-grid grid min-h-screen place-items-center px-4 py-10 text-fg sm:px-6">
      <AuthCard>
        <AuthBrand
          title={mode === "sign-in" ? "Sign in" : "Create account"}
          subtitle="Grok, voice, REA, and the server copy run only for the signed-in owner."
        />
        {sessionError ? (
          <div role="status" className="mt-5 rounded-panel border border-line p-4 text-sm leading-relaxed text-muted">
            <p className="font-medium text-fg">Previous session could not be verified</p>
            <p className="mt-1.5">{sessionError} Start a fresh sign-in below.</p>
            <div className="mt-3 flex flex-wrap gap-4">
              <button className="min-h-11 underline" type="button" onClick={retrySession}>Retry account check</button>
              <a href="/dashboard" className="min-h-11 underline">Open account recovery</a>
            </div>
          </div>
        ) : null}
        <SignInGuide />

        {"checkFailed" in data ? (
          <div role="alert" className="mt-5 rounded-panel border border-line p-4">
            <p>Sign-in status could not be checked.</p>
            <button type="button" className="min-h-11 underline" onClick={() => window.location.reload()}>Retry sign-in check</button>
          </div>
        ) : !supabaseConfigured ? (
          <div
            className="mt-5 rounded-panel border border-line bg-surface-2 px-4 py-3 text-sm leading-relaxed text-muted"
            role="status"
            data-testid="auth-not-configured"
          >
            <p className="font-medium text-fg">Supabase sign-in is not configured</p>
            <p className="mt-1.5">
              {emailAndPasswordEnabled ? "Email and password use Better Auth, a separate sign-in service." : "Email and password require a configured sign-in service."} GitHub and Apple require their own configuration. Google and X require the owner broker when available.
            </p>
          </div>
        ) : null}

        <div
          className="mt-6 grid grid-cols-2 gap-1 rounded-panel border border-line bg-bg p-1"
          role="tablist"
          aria-label="Account mode"
        >
          {(
            [
              ["sign-in", "Sign in"],
              ["sign-up", "Sign up"],
            ] as const
          ).map(([value, label]) => {
            const active = mode === value;
            return (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={busy}
                className={
                  active
                    ? "min-h-11 rounded-[calc(var(--radius-panel)-0.15rem)] bg-fg px-3 text-sm font-semibold text-bg transition-colors disabled:opacity-60"
                    : "min-h-11 rounded-[calc(var(--radius-panel)-0.15rem)] px-3 text-sm font-medium text-muted transition-colors hover:text-fg disabled:opacity-60"
                }
                onClick={() => {
                  setMode(value);
                  setBanner(null);
                  setBannerKind(null);
                  setInfo(null);
                }}
              >
                {label}
              </button>
            );
          })}
        </div>

        {mode === "sign-up" ? (
          <p className="mt-3 text-sm leading-relaxed text-muted" data-testid="owner-signup-note">
            Email sign-up is limited to the workspace owner. If you already have the owner account, sign in.
          </p>
        ) : null}

        {banner && (
          <div
            className="mt-4 flex flex-wrap items-start justify-between gap-3 rounded-panel border border-danger/45 bg-danger/10 px-4 py-3"
            role="alert"
            data-testid="login-error-banner"
            data-failure-kind={bannerKind ?? "auth_error"}
          >
            <p className="text-sm leading-relaxed text-danger">{banner}</p>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {bannerKind && bannerKind !== "auth_error" && <button
                type="button"
                className="inline-flex min-h-11 shrink-0 items-center rounded-panel border border-line bg-surface px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-2 disabled:opacity-60"
                data-testid="login-error-retry"
                disabled={busy}
                onClick={() => retryLastOauth()}
              >
                Retry
              </button>}
              <button
                type="button"
                className="inline-flex min-h-11 shrink-0 items-center rounded-panel border border-line bg-surface px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-2"
                onClick={() => {
                  setBanner(null);
                  setBannerKind(null);
                }}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {info && (
          <div
            className="mt-4 rounded-panel border border-line bg-surface-2 px-4 py-3 text-sm leading-relaxed text-muted"
            role="status"
            data-testid="login-inline-notice"
          >
            {info}
          </div>
        )}

        {!authenticatorChallenge && mode === "sign-in" && "passkeysConfigured" in data && data.passkeysConfigured && <button type="button"
          className="mt-4 min-h-11 w-full rounded-panel border border-line px-3 text-sm" disabled={busy}
          onClick={() => void onPasskey()}>Sign in with a passkey</button>}

        {authenticatorChallenge ? <form className="mt-5 flex flex-col gap-3.5" onSubmit={onAuthenticatorSubmit}>
          <label className="grid gap-1 text-sm">
            {useRecoveryCode ? "Recovery code" : "Authenticator code"}
            <input className={inputClassName} value={authenticatorCode} onChange={event => setAuthenticatorCode(event.target.value)}
              inputMode={useRecoveryCode ? "text" : "numeric"} autoComplete="one-time-code" maxLength={useRecoveryCode ? 64 : 6}
              pattern={useRecoveryCode ? undefined : "[0-9]{6}"} required disabled={busy} />
          </label>
          <button type="submit" disabled={busy} className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink">Verify and sign in</button>
          <button type="button" disabled={busy} className="min-h-11 text-sm underline" onClick={() => {
            setAuthenticatorCode("");
            setUseRecoveryCode(!useRecoveryCode);
          }}>{useRecoveryCode ? "Use authenticator code" : "Use a recovery code"}</button>
          <button type="button" disabled={busy} className="min-h-11 text-sm underline" onClick={() => {
            setAuthenticatorCode("");
            setAuthenticatorChallenge(false);
            setBanner(null);
          }}>Back to password sign-in</button>
        </form> : <form className="mt-5 flex flex-col gap-3.5" onSubmit={onPasswordSubmit}>
          <label className="block text-sm">
            <span className="text-[13px] font-medium text-muted">Email</span>
            <input
              type="email"
              autoComplete="email"
              required
              value={email}
              disabled={busy}
              onChange={(event) => setEmail(event.target.value)}
              className={inputClassName}
              placeholder="you@example.com"
            />
          </label>
          <label className="block text-sm">
            <span className="text-[13px] font-medium text-muted">Password</span>
            <input
              type="password"
              autoComplete={
                mode === "sign-in" ? "current-password" : "new-password"
              }
              required
              minLength={mode === "sign-up" ? 8 : 1}
              value={password}
              disabled={busy}
              onChange={(event) => setPassword(event.target.value)}
              className={inputClassName}
              placeholder={
                mode === "sign-up" ? "At least 8 characters" : "Your password"
              }
            />
          </label>
          <button
            type="submit"
            disabled={busy}
            aria-busy={busy}
            data-testid="login-password-submit"
            className="mind-p4-cta-violet mt-1 w-full"
          >
            {busy ? (
              <>
                <Spinner />
                Working…
              </>
            ) : mode === "sign-in" ? (
              "Sign in"
            ) : (
              "Create account"
            )}
          </button>
        </form>}
        {!authenticatorChallenge && mode === "sign-in" && openRecovery &&
          <button type="button" onClick={openRecovery} disabled={busy} className="mt-2 min-h-11 text-sm font-medium text-muted underline-offset-4 hover:text-fg hover:underline">Forgot password?</button>}
        {!authenticatorChallenge && mode === "sign-in" && !openRecovery && openResetView &&
          <button type="button" onClick={openResetView} disabled={busy} className="mt-2 min-h-11 text-sm font-medium text-muted underline-offset-4 hover:text-fg hover:underline">Forgot password?</button>}

        <div className="my-5 flex items-center gap-3 text-[11px] font-medium uppercase tracking-[0.12em] text-muted">
          <span className="h-px flex-1 bg-line" />
          or
          <span className="h-px flex-1 bg-line" />
        </div>

        <div className="flex flex-col gap-2">
          {oauthButtons.map((item) => {
            const Icon = item.icon;
            const action = resolveLoginProviderAction(item.id, {
              supabaseConfigured,
              betterAuthEnabled: brokerConfigured && authEnabled,
              supabaseOAuthProviders,
            });
            const disabled = busy || action.kind === "not_configured";
            const note = action.kind === "not_configured" ? action.message : undefined;
            return (
              <div key={item.id} className="flex flex-col gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  title={note}
                  aria-label={note ? `${item.label} (${note})` : item.label}
                  data-testid={`login-oauth-${item.id}`}
                  onClick={() => void onProvider(item.id)}
                  className="inline-flex min-h-11 items-center justify-center gap-2.5 rounded-panel border border-line bg-surface-2 px-4 text-sm font-semibold text-fg transition-colors hover:border-fg/25 hover:bg-bg disabled:cursor-not-allowed disabled:opacity-55"
                >
                  <Icon />
                  {item.label}
                </button>
                {note ? (
                  <p className="px-1 text-xs text-muted" data-testid={`login-oauth-${item.id}-note`}>
                    {note}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>

        <div className="mt-6 flex flex-col gap-1 text-sm">
          <Link
            to="/"
            data-testid="login-back-home"
            className="inline-flex min-h-11 items-center font-medium text-muted underline-offset-4 transition-colors hover:text-fg hover:underline"
          >
            Back to the command page
          </Link>
          <Link
            to="/memory"
            data-testid="login-memory-manager"
            className="inline-flex min-h-11 items-center font-medium text-muted underline-offset-4 transition-colors hover:text-fg hover:underline"
          >
            Memory manager
          </Link>
        </div>
      </AuthCard>
    </main>
  );
}
