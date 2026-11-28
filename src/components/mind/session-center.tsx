import { useState } from "react";
import { authClient, getBearerToken } from "@/lib/auth/client";
import { PasskeySettings } from "./passkey-settings";
import { AuthenticatorSettings } from "./authenticator-settings";

type Device = { id: string; current: boolean; device: string; lastActiveAt: string; expiresAt: string };
type Revocation = { id: string; all: boolean };
type PinSettings = { enabled: boolean; needsPassword: boolean; available: boolean };

function sessionRequest(action?: Record<string, unknown>) {
  const token = getBearerToken();
  const headers = new Headers(token ? { authorization: `Bearer ${token}` } : {});
  if (action) headers.set("content-type", "application/json");
  return fetch("/api/mind/sessions", {
    credentials: "same-origin", cache: "no-store", headers,
    ...(action ? { method: "POST", body: JSON.stringify(action) } : {}),
  });
}

export function SessionCenter() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [passkeys, setPasskeys] = useState(false);
  const [authenticator, setAuthenticator] = useState<boolean | null>(null);
  const [recoveryEmail, setRecoveryEmail] = useState<{ address: string; verified: boolean } | null>(null);
  const [pinSettings, setPinSettings] = useState<PinSettings | null>(null);
  const [pendingRevocation, setPendingRevocation] = useState<Revocation | null>(null);
  const [actionPin, setActionPin] = useState("");

  async function verifyEmail(address: string) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const result = await authClient.sendVerificationEmail({ email: address });
      if (result.error || result.data?.status !== true) throw Error(result.error?.message || "Verification email could not be sent.");
      setNotice("The sender accepted your verification email. Open the link in your inbox, then refresh verified sessions.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Verification email could not be sent.");
    } finally {
      setBusy(false);
    }
  }

  async function managePin(action: "pin_set" | "pin_remove", pin: string, password: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await sessionRequest({ action, pin, password });
      const body = await response.json();
      if (!response.ok || !body.ok || typeof body.pinEnabled !== "boolean") {
        throw Error(body.error || "The account PIN change could not be verified.");
      }
      setPinSettings(previous => previous && { ...previous, enabled: body.pinEnabled });
      setPendingRevocation(null);
      setActionPin("");
      setNotice(body.pinEnabled ? "Account PIN saved." : "Account PIN removed.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The account PIN change could not be verified.");
    } finally {
      setBusy(false);
    }
  }

  function startRevocation(revocation: Revocation) {
    setNotice("");
    setError("");
    if (pinSettings?.enabled) {
      setPendingRevocation(revocation);
      setActionPin("");
      return;
    }
    const prompt = revocation.all ? "Revoke every other Better Auth session? Keep this session open to verify the result."
      : "Revoke this other session? It will need to sign in again. Saved workspace data is kept.";
    if (window.confirm(prompt)) void load(revocation);
  }

  async function load(revocation?: Revocation, pin?: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    let revokeConfirmed = false;
    try {
      if (revocation) {
        const response = await sessionRequest(revocation.all
          ? { action: "lockdown", currentId: revocation.id, pin }
          : { action: "revoke", id: revocation.id, pin });
        const body = await response.json();
        if (!response.ok || !body.ok) {
          if (body.code === "ACCOUNT_PIN_REQUIRED") {
            setPendingRevocation(revocation);
            setPinSettings(previous => previous && { ...previous, enabled: true });
            setError(body.error);
            return;
          }
          throw Error(body.error || "Revocation could not be confirmed.");
        }
        setPendingRevocation(null);
        if (revocation.all) {
          if (!Array.isArray(body.sessions)) throw Error("Session lockdown could not be confirmed.");
          setDevices(body.sessions);
          setNotice(body.remainingOther === 0 ? "Session lockdown verified. This is the only active Better Auth session." :
            "The provider acknowledged revocation. Refresh to review the other sessions still listed.");
          return;
        }
        if (body.revokedId !== revocation.id) throw Error("Revocation could not be confirmed.");
        revokeConfirmed = true;
      }
      const response = await sessionRequest();
      const body = await response.json();
      if (!response.ok || !body.ok || !Array.isArray(body.sessions)) throw new Error(body.error || "Session details are unavailable.");
      setDevices(body.sessions);
      setPasskeys(body.passkeys === true);
      setAuthenticator(typeof body.passwordAuthenticator === "boolean" ? body.passwordAuthenticator : null);
      setRecoveryEmail(typeof body.recoveryEmail?.address === "string" && typeof body.recoveryEmail.verified === "boolean"
        ? body.recoveryEmail : null);
      setPinSettings(typeof body.pin?.enabled === "boolean" && typeof body.pin.needsPassword === "boolean"
        && typeof body.pin.available === "boolean" ? body.pin : null);
      if (revocation) {
        setNotice(body.sessions.some((row: Device) => row.id === revocation.id)
          ? "The provider acknowledged revocation. This session still appears in its list."
          : "Revocation confirmed. The refreshed list no longer includes that session.");
      }
    } catch (caught) {
      setDevices(null);
      setPasskeys(false);
      setAuthenticator(null);
      setRecoveryEmail(null);
      setPinSettings(null);
      setPendingRevocation(null);
      if (revokeConfirmed) setNotice("The provider acknowledged revocation. Refresh to verify the current list.");
      else if (revocation) setNotice("Refresh the list before retrying revocation.");
      setError(caught instanceof Error ? caught.message : "Session details are unavailable.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="settings-card space-y-3 rounded-panel p-4 text-sm">
    <h3 className="font-semibold">Sessions and recovery</h3>
    <p className="text-muted">After signing in again, use the original send ID to check an unfinished request.</p>
    <button type="button" disabled={busy} className="min-h-11 rounded-panel border border-line px-3" onClick={() => void load()}>{busy ? "Checking…" : "Refresh verified sessions"}</button>
    {devices?.some(device => device.current) && <div className="space-y-1">
      <p className="text-muted">Session lockdown signs other Better Auth devices out. Future sign-ins still follow your sign-in provider’s rules.</p>
      {devices.filter(device => device.current).map(device => <button key={device.id} type="button" disabled={busy}
        className="min-h-11 rounded-panel border border-line px-3 text-warning" onClick={() => startRevocation({ id: device.id, all: true })}>
        Revoke all other sessions
      </button>)}
    </div>}
    {pendingRevocation && <form aria-label="Confirm session revocation" className="space-y-2 rounded-panel border border-line p-3" onSubmit={event => {
      event.preventDefault();
      void load(pendingRevocation, actionPin);
      setActionPin("");
    }}>
      <p>{pendingRevocation.all ? "Revoke all other sessions?" : "Revoke this session?"}</p>
      <label className="block">Account PIN
        <input autoComplete="off" className="ml-2 min-h-11 rounded-panel border border-line bg-bg px-2" type="password"
          inputMode="numeric" pattern="[0-9]{6,12}" required value={actionPin} onChange={event => setActionPin(event.target.value)} />
      </label>
      <button type="submit" disabled={busy} className="min-h-11 rounded-panel border border-line px-3 text-warning">Confirm revocation</button>
      <button type="button" disabled={busy} className="min-h-11 px-3" onClick={() => {
        setPendingRevocation(null);
        setActionPin("");
        setError("");
      }}>Cancel</button>
    </form>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {devices?.length === 0 && <p>The provider returned an empty session list.</p>}
    {devices?.map(device => <article key={device.id} className="break-words rounded-panel border border-line p-3">
      <p>{device.current ? "Current session" : "Other session"} · {device.device}</p>
      <p className="text-xs text-muted">Last active {device.lastActiveAt} · Expires {device.expiresAt}</p>
      {!device.current && <button type="button" disabled={busy} className="min-h-11 text-warning" onClick={() => startRevocation({ id: device.id, all: false })}>Revoke this session</button>}
    </article>)}
    {pinSettings && <AccountPinSettings settings={pinSettings} busy={busy} onChange={managePin} />}
    {passkeys && <PasskeySettings />}
    {authenticator !== null && <AuthenticatorSettings enabled={authenticator} refresh={() => load()} />}
    {recoveryEmail && <section className="space-y-2 rounded-panel border border-line p-3" aria-label="Recovery email">
      <h4 className="font-medium">Recovery email</h4>
      <p className="break-all">{recoveryEmail.address} · {recoveryEmail.verified ? "Verified" : "Verification required"}</p>
      {!recoveryEmail.verified && <button type="button" disabled={busy} className="min-h-11 rounded-panel border border-line px-3"
        onClick={() => void verifyEmail(recoveryEmail.address)}>Send verification email</button>}
    </section>}
  </section>;
}

function AccountPinSettings({ settings, busy, onChange }: {
  settings: PinSettings;
  busy: boolean;
  onChange: (action: "pin_set" | "pin_remove", pin: string, password: string) => Promise<void>;
}) {
  const [pin, setPin] = useState("");
  const [password, setPassword] = useState("");
  const inputClass = "ml-2 min-h-11 max-w-full rounded-panel border border-line bg-bg px-2";

  function submit(action: "pin_set" | "pin_remove") {
    void onChange(action, action === "pin_set" ? pin : "", password);
    setPin("");
    setPassword("");
  }

  return <section aria-label="Account PIN settings" className="space-y-2 rounded-panel border border-line p-3">
    <h4 className="font-medium">Account PIN</h4>
    <p className="text-muted">{settings.enabled ? "PIN enabled." : "PIN disabled."} {settings.available
      ? "Require a PIN to revoke other devices. To set, replace, or remove it, sign out and sign in again first."
      : "PIN setup requires a persistent sign-in configuration."}</p>
    {settings.available && <form className="space-y-2" onSubmit={event => { event.preventDefault(); submit("pin_set"); }}>
      {settings.needsPassword && <label className="block">Current password
        <input autoComplete="current-password" className={inputClass} type="password" maxLength={256}
          value={password} onChange={event => setPassword(event.target.value)} required />
      </label>}
      <label className="block">New PIN (6–12 digits)
        <input autoComplete="new-password" className={inputClass} type="password" inputMode="numeric" pattern="[0-9]{6,12}"
          value={pin} onChange={event => setPin(event.target.value)} required />
      </label>
      <button type="submit" disabled={busy} className="min-h-11 rounded-panel border border-line px-3">{settings.enabled ? "Replace account PIN" : "Set account PIN"}</button>
      {settings.enabled && <button type="button" disabled={busy || (settings.needsPassword && !password)}
        className="min-h-11 px-3 text-warning" onClick={() => {
          if (window.confirm("Remove the PIN requirement for revoking other sessions?")) submit("pin_remove");
        }}>Remove account PIN</button>}
    </form>}
  </section>;
}
