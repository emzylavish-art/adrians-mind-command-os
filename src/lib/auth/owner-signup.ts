/**
 * Public email sign-up is limited to the workspace owner.
 * Sign-in and password reset do not create a user, so they never hit this gate.
 * A federated callback may create a distinct Google or X identity; those emails
 * are not the owner Gmail address and must not be rejected here.
 * Loopback fixture hosts may still create local test accounts. A hosted runtime
 * never uses that exception, even if the request URL looks local.
 */

export const OWNER_SIGNUP_EMAIL = "emzylavish@gmail.com";
export const OWNER_SIGNUP_REJECTION = "Sign-up is limited to the workspace owner. Sign in with the owner account.";

export function isOwnerSignupEmail(email: string | null | undefined): boolean {
  return (email ?? "").trim().toLowerCase() === OWNER_SIGNUP_EMAIL;
}

export function isEmailSignupPath(path: string | null | undefined): boolean {
  return /(?:^|\/)sign-up\/email\/?$/i.test(path ?? "");
}

export function isSignupPath(path: string | null | undefined): boolean {
  return /(?:^|\/)sign-up(?:\/|$)/i.test(path ?? "");
}

/** Better Auth's OAuth callback, including the route pattern and a concrete provider path. */
export function isFederatedCreatePath(path: string | null | undefined): boolean {
  return /(?:^|\/)callback(?:\/|$)/i.test(path ?? "");
}

export function requestHostname(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return "";
  }
}

export function localFixtureSignupAllowed(hostname: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "::1") return false;
  if (env.VERCEL || env.VERCEL_ENV || env.VERCEL_URL || env.GROK_PROJECT_ID) return false;
  if (env.DATABASE_URL?.trim() || env.POSTGRES_URL?.trim()) return false;
  if (env.NODE_ENV === "production") return false;
  return true;
}

export function publicEmailSignupAllowed(input: {
  email: string | null | undefined;
  hostname: string;
  env?: NodeJS.ProcessEnv;
}): boolean {
  if (isOwnerSignupEmail(input.email)) return true;
  return localFixtureSignupAllowed(input.hostname, input.env ?? process.env);
}

export type PublicSignupDecision =
  | { action: "ignore" }
  | { action: "allow" }
  | { action: "reject"; status: 403 | 404; message: string };

/** Decide a public email sign-up before Better Auth sees it. Other auth paths are ignored. */
export function decidePublicEmailSignup(input: {
  method: string;
  pathname: string;
  email: string | null | undefined;
  hostname: string;
  env?: NodeJS.ProcessEnv;
}): PublicSignupDecision {
  if (input.method.toUpperCase() !== "POST" || !isSignupPath(input.pathname)) return { action: "ignore" };
  if (!isEmailSignupPath(input.pathname)) return { action: "reject", status: 404, message: "Sign-up is unavailable." };
  if (!publicEmailSignupAllowed(input)) return { action: "reject", status: 403, message: OWNER_SIGNUP_REJECTION };
  return { action: "allow" };
}

/**
 * Better Auth calls this before inserting a user. Returning false cancels the insert.
 * Federated callbacks stay allowed so a distinct owner identity is not locked out.
 */
export function allowUserCreate(input: {
  email: string | null | undefined;
  path: string | null | undefined;
  hostname?: string;
  env?: NodeJS.ProcessEnv;
}): boolean {
  if (isFederatedCreatePath(input.path)) return true;
  if (isEmailSignupPath(input.path)) {
    return publicEmailSignupAllowed({ email: input.email, hostname: input.hostname ?? "", env: input.env });
  }
  return isOwnerSignupEmail(input.email);
}
