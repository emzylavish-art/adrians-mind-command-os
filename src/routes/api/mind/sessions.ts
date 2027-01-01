import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { requireUserId } from "@/lib/auth/verify.server";
import { auth } from "@/lib/auth/server";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { publicSessionRows, sessionToRevoke } from "@/lib/auth/session-center";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { readJsonObjectBody } from "@/lib/mind/request-body";
import { freshPasskeySession, passkeyConfiguration } from "@/lib/auth/passkey-policy";
import { accountMailConfiguration } from "@/lib/auth/account-mail";
import { withUserScope } from "@/lib/db";
import { accountPinEnabled, authorizeAccountPin, reservePinManagement, saveAccountPin, validAccountPin } from "@/lib/auth/account-pin.server";
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const INTERNAL_SESSION_ERROR_RE = /(select\s+|insert\s+|update\s+|delete\s+|postgres|pglite|relation\s+"?|column\s+"?|syntax error|enoent|eacces|epipe|econn|\bat\s+\S+:\d+|\/home\/|\/var\/|\/tmp\/|stack|secret|token|bearer|api[_-]?key)/i;
function safeSessionError(error: unknown, status: number, fallback: string): string {
  if (status === 401) return "Sign in is required.";
  if (!(error instanceof Error)) return fallback;
  const msg = error.message.trim();
  if (!msg || msg.length > 160 || INTERNAL_SESSION_ERROR_RE.test(msg)) return fallback;
  return msg;
}
async function current(request: Request) {
  const owner = await requireUserId(readBearerToken(request));
  const session = await auth.api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
  if (!session || session.user.id !== owner) return null;
  return { owner, session, rows: await auth.api.listSessions({ headers: request.headers }) };
}
export const Route = createFileRoute("/api/mind/sessions")({ server: { handlers: {
  GET: async ({ request }) => {
    try {
      const result = await current(request);
      if (!result) return reply({ ok: false, error: "This account’s sign-in provider does not expose device sessions through Adrian. Manage sessions with that provider. No device list was inferred." }, 409);
      const accounts = await auth.api.listUserAccounts({ headers: request.headers });
      const credential = accounts.some(account => account.providerId === "credential");
      const origin = new URL(request.url).origin;
      return reply({
        ok: true, source: "Better Auth",
        passkeys: passkeyConfiguration(process.env)?.origin === origin,
        passwordAuthenticator: credential && "twoFactorEnabled" in result.session.user && typeof result.session.user.twoFactorEnabled === "boolean" ? result.session.user.twoFactorEnabled : null,
        recoveryEmail: credential && accountMailConfiguration(process.env)?.origin === origin
          ? { address: result.session.user.email, verified: result.session.user.emailVerified } : null,
        pin: {
          enabled: await withUserScope(result.owner, (tx) => accountPinEnabled(tx, result.owner)),
          needsPassword: credential,
          available: Boolean(process.env.BETTER_AUTH_SECRET?.trim()),
        },
        sessions: publicSessionRows(result.rows, result.owner, result.session.session.id),
      });
    } catch (error) {
      const status = sessionErrorStatus(error);
      return reply({ ok: false, error: safeSessionError(error, status, "Session verification is unavailable.") }, status);
    }
  },
  POST: async ({ request }) => {
    const origin = assertSameOrigin(request); if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
    try {
      const parsed = await readJsonObjectBody(request, 4096);
      if (!parsed.ok) return reply({ ok: false, error: parsed.error }, parsed.status);
      const body = parsed.body;
      const managePin = body.action === "pin_set" || body.action === "pin_remove";
      if ((body.action !== "revoke" || typeof body.id !== "string") &&
          (body.action !== "lockdown" || typeof body.currentId !== "string") && !managePin) return reply({ ok: false, error: "Choose a session action." }, 400);
      const result = await current(request); if (!result) return reply({ ok: false, error: "Session ownership could not be verified." }, 409);
      // The preview fallback is process-local. A saved PIN needs the persistent sign-in secret.
      const secret = process.env.BETTER_AUTH_SECRET?.trim();
      if (managePin) {
        if (!secret) return reply({ ok: false, error: "PIN setup requires a persistent sign-in configuration." }, 503);
        if (!freshPasskeySession(result.session.session.createdAt)) return reply({ ok: false, error: "Sign out and sign in again before setting or recovering your account PIN." }, 403);
        const newPin = body.action === "pin_remove" ? null : body.pin;
        if (newPin !== null && !validAccountPin(newPin)) return reply({ ok: false, error: "Choose a PIN with 6 to 12 digits." }, 400);
        const accounts = await auth.api.listUserAccounts({ headers: request.headers });
        const credential = accounts.some(account => account.providerId === "credential");
        const password = body.password;
        if (credential && (typeof password !== "string" || !password || password.length > 256)) {
          return reply({ ok: false, error: "Enter your current account password." }, 400);
        }
        const revision = await withUserScope(result.owner, (tx) => reservePinManagement(tx, result.owner));
        if (!revision) return reply({ ok: false, error: "Too many PIN changes or password attempts. Try again in 15 minutes." }, 429);
        if (credential && typeof password === "string") {
          try {
            const verified = await auth.api.verifyPassword({ headers: request.headers, body: { password } });
            if (!verified.status) return reply({ ok: false, error: "The current password could not be verified." }, 403);
          } catch { return reply({ ok: false, error: "The current password could not be verified." }, 403); }
        }
        if (!await withUserScope(result.owner, (tx) => saveAccountPin(tx, result.owner, revision, newPin, secret))) {
          return reply({ ok: false, error: "The PIN changed in another session. Refresh before trying again." }, 409);
        }
        return reply({ ok: true, pinEnabled: newPin !== null });
      }
      const pin = await withUserScope(result.owner, (tx) => authorizeAccountPin(tx, result.owner, body.pin, secret));
      if (pin === "unavailable") return reply({ ok: false, error: "The account PIN cannot be verified until the sign-in configuration is restored." }, 503);
      if (pin !== "allowed") {
        const error = pin === "locked" ? "PIN attempts are locked for 15 minutes. Sign in again to recover your PIN."
          : pin === "incorrect" ? "Incorrect account PIN." : "Enter your account PIN to revoke sessions.";
        return reply({ ok: false, error, code: "ACCOUNT_PIN_REQUIRED" }, pin === "locked" ? 429 : 403);
      }
      if (body.action === "lockdown") {
        const currentId = result.session.session.id;
        if (body.currentId !== currentId) return reply({ ok: false, error: "The current session changed. Refresh sessions and review the action again." }, 409);
        const acknowledgement = await auth.api.revokeOtherSessions({ headers: request.headers });
        if (acknowledgement.status !== true) return reply({ ok: false, error: "The provider did not confirm session revocation. Refresh sessions before trying again." }, 503);
        const refreshed = await current(request);
        if (!refreshed || refreshed.owner !== result.owner || refreshed.session.session.id !== currentId) {
          return reply({ ok: false, error: "The provider acknowledged revocation. The current session could not be reverified." }, 409);
        }
        const sessions = publicSessionRows(refreshed.rows, result.owner, currentId);
        return reply({ ok: true, sessions, remainingOther: sessions.filter(row => !row.current).length });
      }
      if (typeof body.id !== "string") return reply({ ok: false, error: "Choose a session to revoke." }, 400);
      const selected = sessionToRevoke(result.rows, result.owner, body.id, result.session.session.id); if (!selected.ok) return reply(selected, 409);
      await auth.api.revokeSession({ headers: request.headers, body: { token: selected.token } });
      return reply({ ok: true, revokedId: body.id });
    } catch (error) {
      const status = sessionErrorStatus(error);
      return reply({ ok: false, error: safeSessionError(error, status, "The session was not revoked.") }, status);
    }
  },
} } });
