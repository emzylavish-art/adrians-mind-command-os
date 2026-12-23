export type AuthenticatorVerificationAction = "verify-totp" | "verify-backup-code";
export type AuthenticatorAccountAction = "enable" | "disable";
export type AuthenticatorAction = AuthenticatorVerificationAction | AuthenticatorAccountAction;

type AuthenticatorAccessInput = {
  action: string | undefined;
  canonicalUserId: string | null;
  sessionUserId: string | null;
  freshSession: boolean;
};

type AuthenticatorAccessDecision = { allowed: true } | { allowed: false; status: 401 | 403 | 404 | 409; message: string };

/**
 * Keep second-factor verification available to Better Auth's short-lived,
 * first-factor challenge session, while requiring the canonical owner session
 * for every authenticator-management action.
 */
export function authenticatorAccess(input: AuthenticatorAccessInput): AuthenticatorAccessDecision {
  const { action, canonicalUserId, sessionUserId, freshSession } = input;
  if (!action || !["enable", "disable", "verify-totp", "verify-backup-code"].includes(action)) {
    return { allowed: false, status: 404, message: "Authenticator action unavailable." };
  }

  const isVerification = action === "verify-totp" || action === "verify-backup-code";
  if (!canonicalUserId && isVerification) {
    // The first-factor challenge has no app session. If a different app session
    // is present while canonical identity resolution failed, do not let that
    // ambiguous mixed-account state reach Better Auth's challenge verifier.
    return sessionUserId
      ? { allowed: false, status: 401, message: "Sign in with the account that owns this authenticator." }
      : { allowed: true };
  }
  if (!canonicalUserId || !sessionUserId || sessionUserId !== canonicalUserId) {
    return { allowed: false, status: 401, message: "Sign in with the account that owns this authenticator." };
  }
  if (!freshSession) {
    return { allowed: false, status: 403, message: "Sign in again before changing your authenticator." };
  }
  if (action === "verify-backup-code") {
    return { allowed: false, status: 409, message: "Sign out before using a recovery code to sign in." };
  }
  return { allowed: true };
}
