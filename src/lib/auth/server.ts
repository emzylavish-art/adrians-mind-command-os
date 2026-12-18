/**
 * Self-hosted Better Auth for THIS app (server-only).
 *
 * Runtime capabilities are derived from the actual deployment mode and verified
 * schema. Email/password is controlled by `./email-password`; storage and signing
 * readiness are enforced here.
 *
 * The app runs its own Better Auth at `/api/auth/*`, so the session cookie stays
 * on this app's own origin. Sign-in federates to the shared **Grok auth broker**
 * (`GROK_AUTH_ISSUER`) via the `genericOAuth` plugin — the broker brokers the
 * upstream sign-in methods (Google, X, …) and holds their shared secrets; this
 * app only holds its own client id/secret and names the upstream it wants via
 * each provider's `idp` hint.
 *
 * Tri-mode:
 *   - Deployed: the deployer injects a per-app `GROK_AUTH_*`, canonical
 *     `BETTER_AUTH_URL`, durable `DATABASE_URL`, and a 32+ character
 *     `BETTER_AUTH_SECRET`; without the required storage/signing configuration,
 *     Better Auth stays disabled. Federation also requires the per-app client pair.
 *   - Sandbox live preview: the public preview client id may be used, but its
 *     secret must be injected at runtime. No client secret is committed to source.
 *     Sessions persist in embedded PGLite and are cleared on process restart.
 *   - Off (`VITE_AUTH_ENABLED=false`): no federated provider; only the explicit
 *     local loopback preview identity is available, and hosted requests fail closed.
 *
 * NEVER import this from client code — it pulls in `pg` + runtime signing secrets +
 * server-only Better Auth internals. The client uses `@/lib/auth/client`;
 * components read the user via `@/lib/auth/use-current-user`; server functions get
 * a verified id via `@/lib/auth/middleware`.
 */
import { betterAuth } from "better-auth";
import { passkey } from "@better-auth/passkey";
import { bearer, genericOAuth, twoFactor } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { getCookie } from "@tanstack/react-start/server";
import { randomBytes } from "node:crypto";
import { ensureDbReady, getPglite, getSql } from "../db";
import { resolveAuthDeployment } from "./auth-config.ts";
import { emailAndPasswordEnabled } from "./email-password";
import { allowUserCreate, requestHostname } from "./owner-signup";
import { passkeyConfiguration } from "./passkey-policy";
import { readAuthSchemaSupport, type AuthSchemaRow, type AuthSchemaSupport } from "./auth-schema-gate";
import { accountMailConfiguration } from "./account-mail";
import { sendAccountMail } from "./account-mail.server";
import { postgresPool } from "./pg-pool";
import { vercelRuntimeHosts } from "./runtime-origins";
import { GATE_PROVIDER_ID, gateIdentitySessions } from "./gate-session.server";
import { GROK_PROVIDERS } from "./providers";
import { pgliteDialect } from "./pglite-dialect";
import {
  GROK_ISSUER_DEFAULT,
  PREVIEW_ALLOWED_HOSTS,
} from "./preview";

/**
 * Preview secret must outlive module reloads: PGLite (and its session rows) is
 * stored on `globalThis`, so an HMR re-eval of this file must NOT mint a new
 * signing secret or every existing session becomes invalid mid-dev. Process
 * restart clears both the secret and PGLite together.
 *
 * Cloudflare Workers forbid crypto and async I/O at module-global scope, so
 * neither PGLite bootstrap nor preview secret minting run on import.
 */
const globalAuthRef = globalThis as typeof globalThis & {
  __grokAuthPreviewSecret__?: string;
};
function previewAuthSecret(): string {
  globalAuthRef.__grokAuthPreviewSecret__ ??= randomBytes(32).toString("hex");
  return globalAuthRef.__grokAuthPreviewSecret__;
}

let authInstance: ReturnType<typeof createAuth> | null = null;
let activeAuthSchema: AuthSchemaSupport | null = null;

/** Read an env var, treating empty/whitespace as unset. */
const env = (key: string): string | undefined => {
  const value = process.env[key]?.trim();
  return value ? value : undefined;
};

// Preview credentials are deliberately scoped to the sandbox. Hosted deployments
// require their own client pair and durable Postgres before Better Auth is ready.
const authDeployment = resolveAuthDeployment(process.env);
const grokIssuer = env("GROK_AUTH_ISSUER") ?? GROK_ISSUER_DEFAULT;
const grokClientId = authDeployment.clientId;
const grokClientSecret = authDeployment.clientSecret;
const passkeys = passkeyConfiguration(process.env);

/** True when at least one Better Auth method has valid storage for this mode. */
export const authConfigured = authDeployment.enabled && authDeployment.storageReady
  && (emailAndPasswordEnabled || Boolean(passkeys) || authDeployment.federatedConfigured);
/** Whether a Better Auth cookie can be verified against durable, correctly signed storage. */
export const authStorageReady = authDeployment.enabled && authDeployment.storageReady;

// This app's own Better Auth origin. When deployed the deployer injects the
// public URL. In the sandbox live preview there's no fixed URL (each preview gets
// a dynamic `*.grok-sandbox.com` host), so we hand Better Auth a dynamic baseURL:
// it derives the origin per-request from the (proxied) host, validated against the
// preview allowlist, which makes the OAuth `redirect_uri` the concrete preview URL
// the broker's preview client accepts.
const explicitBaseURL = authDeployment.baseURL;
const accountMail = accountMailConfiguration(process.env);
// Explicit `string[]` (not a readonly tuple) — Better Auth's DynamicBaseURLConfig
// requires a mutable `allowedHosts: string[]`.
const previewAllowedHosts: string[] = authDeployment.workspacePreview ? [...PREVIEW_ALLOWED_HOSTS] : [];
// Local `npm run dev` (port 8080 contract). Browsers may send Origin as any of
// these for the same server — trusting only `localhost` rejects `127.0.0.1` and
// breaks email/password with "Invalid origin".
const LOCAL_DEV_ORIGINS: string[] = [
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://[::1]:8080",
];
const localDevHosts = authDeployment.workspacePreview ? ["localhost", "127.0.0.1", "[::1]"] : [];
const localDevOrigins = authDeployment.workspacePreview ? LOCAL_DEV_ORIGINS : [];
const APP_PUBLIC_HOSTS = ["adrians-mind.vercel.app"];
const runtimeVercelHosts = vercelRuntimeHosts({ VERCEL_URL: process.env.VERCEL_URL, VERCEL_BRANCH_URL: process.env.VERCEL_BRANCH_URL });
const APP_PUBLIC_ORIGINS = APP_PUBLIC_HOSTS.map((host) => `https://${host}`);
const baseURL = explicitBaseURL ?? {
  // Include loopback hosts so dynamic baseURL resolves for local email/password
  // (not only the preview wildcard).
  allowedHosts: [...previewAllowedHosts, ...APP_PUBLIC_HOSTS, ...runtimeVercelHosts, ...localDevHosts],
  // `auto` → trust both http:// and https:// expansions of allowedHosts
  // (preview is https; local dev is http).
  protocol: "auto" as const,
  fallback: "http://localhost:8080",
};

// Origins Better Auth accepts on credentialed POSTs (sign-up/sign-in, etc.).
// Missing entries here surface as FORBIDDEN "Invalid origin".
const trustedOrigins: string[] = [...new Set([
  ...(explicitBaseURL ? [explicitBaseURL] : []),
  ...previewAllowedHosts,
  ...previewAllowedHosts.flatMap((host) => [`https://${host}`, `http://${host}`]),
  ...localDevOrigins,
  ...APP_PUBLIC_ORIGINS,
  ...runtimeVercelHosts.map((host) => `https://${host}`),
])];

const databaseUrl = authDeployment.databaseUrl;

// Static broker OAuth endpoints (skip OIDC discovery on every sign-in / callback).
// Discovery would cost an extra network hop to the broker before the popup can
// even redirect to Google/X — the live-preview popup felt stuck on the app for
// that whole round-trip. These paths match the broker's discovery document.
const issuerBase = grokIssuer.replace(/\/+$/, "");
const grokAuthorizationUrl = `${issuerBase}/api/auth/oauth2/authorize`;
const grokTokenUrl = `${issuerBase}/api/auth/oauth2/token`;
const grokUserInfoUrl = `${issuerBase}/api/auth/oauth2/userinfo`;

// Real Postgres when DATABASE_URL or POSTGRES_URL is set (deployed apps), else the app's
// embedded PGLite (preview) via a Kysely dialect — so Better Auth persists to the
// SAME DB as app data, including email/password users. Both use the Better Auth
// schema from `migrations/auth/0001_auth.sql`, copied into `migrations/` when
// the app turns sign-in on.
const database = databaseUrl
  ? postgresPool(databaseUrl)
  : { dialect: pgliteDialect(() => getPglite()), type: "postgres" as const };

/** Session token cookie name — also read by the live-preview popup completion page. */
export const SESSION_TOKEN_COOKIE = "__Host-grok-auth.session_token";

// Built separately so the `betterAuth({...})` call stays easy to edit without
// breaking brackets (models often trip on the conditional plugin spread).
const grokOAuthPlugin = authDeployment.federatedConfigured
  ? genericOAuth({
      config: GROK_PROVIDERS.map(({ providerId, idp }) => ({
        providerId,
        clientId: grokClientId as string,
        clientSecret: grokClientSecret as string,
        // Prefer static endpoints over `discoveryUrl` so initiating (and
        // completing) OAuth does not wait on a broker discovery fetch.
        authorizationUrl: grokAuthorizationUrl,
        tokenUrl: grokTokenUrl,
        userInfoUrl: grokUserInfoUrl,
        scopes: ["openid", "profile", "email"],
        // `prompt: "login"` forces the broker to re-authenticate against the
        // upstream on every sign-in instead of silently reusing an existing
        // broker session. Combined with the broker sending Google
        // `prompt=select_account`, the user always gets the account chooser
        // and can pick (or switch) which account to sign in with.
        authorizationUrlParams: { idp, prompt: "login" },
      })),
    })
  : null;

function createAuth() {
  // Request-time only: bootstrap after import, and await the preview schema before
  // Better Auth is constructed so a cold start cannot race its own migrations.
  const schemaPromise = !authDeployment.workspacePreview && !authDeployment.storageReady
    ? Promise.reject(new Error("Hosted Better Auth requires a canonical URL and durable Postgres; sign-in is disabled until deployment configuration is complete."))
    : databaseUrl && "query" in database
      ? readAuthSchemaSupport((sql) => database.query(sql))
      : ensureDbReady().then(async () => {
      const sql = await getSql();
      return readAuthSchemaSupport(async (query) => ({ rows: await sql.query<Partial<AuthSchemaRow>>(query) }));
    });
  return schemaPromise.then((schema) => {
    activeAuthSchema = schema;
    if (databaseUrl && (!schema.available || !schema.core || schema.twoFactorPartial)) {
      throw new Error("Authentication schema is unavailable or inconsistent. Sign-in is temporarily unavailable; retry after database recovery or migration.");
    }
    if (databaseUrl && !schema.twoFactor) console.warn("Two-factor sign-in is not loaded because its database columns are not present.");
    if (databaseUrl && passkeys && !schema.passkey) console.warn("Passkey sign-in is not loaded because its database table is not present.");
  return betterAuth({
  baseURL,
  // Deployed apps inject BETTER_AUTH_SECRET. Preview: process-stable secret on
  // globalThis so HMR doesn't invalidate PGLite-backed sessions (see above).
  secret: authDeployment.betterAuthSecret ?? previewAuthSecret(),
  database,

  // CSRF / origin check for credentialed auth POSTs (email sign-up/sign-in, …).
  // See `trustedOrigins` construction above — must cover live preview hosts AND
  // local loopback variants, or clients get "Invalid origin".
  trustedOrigins,

  databaseHooks: {
    user: {
      create: {
        before: async (user, context) => {
          const path = context && typeof context.path === "string" ? context.path : "";
          const requestUrl = context?.request instanceof Request ? context.request.url : "";
          if (!allowUserCreate({
            email: typeof user.email === "string" ? user.email : null,
            path: path || requestUrl,
            hostname: requestHostname(requestUrl),
          })) return false;
        },
      },
    },
  },

  // Encrypt broker-issued OAuth tokens at rest, and treat the broker's upstreams
  // as trusted first-party identities. The broker owns identity and X emails are
  // synthetic/unverified, so WITHOUT this a login can fail with
  // `account_not_linked` (Better Auth refuses to attach an untrusted, unverified
  // identity to an existing user). Google and X carry DISTINCT emails, so this
  // never merges them into one user — they stay separate identities.
  account: {
    encryptOAuthTokens: true,
    accountLinking: {
      enabled: true,
      trustedProviders: [
        ...GROK_PROVIDERS.map((p) => p.providerId),
        GATE_PROVIDER_ID,
      ],
      // X's synthetic email is never "verified", so don't gate linking on the
      // local user's email-verified state.
      requireLocalEmailVerified: false,
    },
  },

  // A remote revocation must take effect on the next session read, including the account UI.
  session: { cookieCache: { enabled: false } },

  // Local email/password — toggled only via `./email-password` (not a plugin).
  ...(authConfigured && emailAndPasswordEnabled ? { emailAndPassword: {
    enabled: true,
    ...(accountMail ? {
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 900,
      sendResetPassword: async ({ user, token }: { user: { id: string; email: string; emailVerified: boolean }; token: string }) => {
        const credential = user.emailVerified ? await (await auth.$context).internalAdapter.findCredentialAccount(user.id) : null;
        if (credential?.password) {
          // Return the same public response for eligible and ineligible accounts.
          if (!await sendAccountMail(accountMail, "reset", user.email, token)) console.warn("Password recovery email was not acknowledged.");
        }
      },
      onPasswordReset: async ({ user }: { user: { id: string } }) => {
        const { adapter } = await auth.$context;
        for (const prefix of ["reset-password:", "2fa-"]) {
          await adapter.deleteMany({ model: "verification", where: [
            { field: "value", value: user.id },
            { field: "identifier", operator: "starts_with", value: prefix },
          ] });
        }
      },
    } : {}),
  } } : {}),
  ...(authConfigured && accountMail ? { emailVerification: {
    expiresIn: 1800,
    sendVerificationEmail: async ({ user, token }: { user: { email: string }; token: string }) => {
      if (!await sendAccountMail(accountMail, "verify", user.email, token)) throw Error("Verification email was not acknowledged.");
    },
  } } : {}),

  // `__Host-` prefixed cookies: the browser REFUSES any same-named cookie that
  // carries a `Domain` attribute, so a sibling `*.grok.me` app cannot "toss" a
  // `Domain=.grok.me` session cookie onto this app. `__Host-` requires Secure +
  // Path=/ + no Domain; Better Auth otherwise uses `__Secure-` (which permits
  // Domain), so we drop its auto prefix (`useSecureCookies: false`) and set
  // Secure + the names ourselves. (Browsers allow Secure cookies on
  // `http://localhost`, so local dev still works.)
  advanced: {
    useSecureCookies: false,
    defaultCookieAttributes: { secure: true, sameSite: "lax", path: "/" },
    cookies: {
      session_token: { name: SESSION_TOKEN_COOKIE },
      session_data: { name: "__Host-grok-auth.session_data" },
      account_data: { name: "__Host-grok-auth.account_data" },
      dont_remember: { name: "__Host-grok-auth.dont_remember" },
      passkey_challenge: { name: "__Host-adrian.passkey_challenge" },
      two_factor: { name: "__Host-adrian.two_factor" },
    },
  },

  plugins: [
    gateIdentitySessions(),
    ...(authConfigured && schema.twoFactor ? [twoFactor({
      issuer: "Adrian's Mind",
      allowPasswordless: false,
      skipVerificationOnEnable: false,
      backupCodeOptions: { storeBackupCodes: "encrypted" },
    })] : []),
    ...(authConfigured && passkeys && schema.passkey ? [passkey({
      rpID: passkeys.rpID, rpName: "Adrian's Mind", origin: passkeys.origin,
      advanced: { webAuthnChallengeCookie: "passkey_challenge" },
      registration: { requireSession: true },
      authenticatorSelection: { userVerification: "required", residentKey: "required" },
    })] : []),

    // One genericOAuth provider per upstream (when auth is on), all federating
    // to the broker with the SAME client and differing only by the `idp` hint.
    ...(grokOAuthPlugin ? [grokOAuthPlugin] : []),

    // Accept `Authorization: Bearer <session-token>` as an alternative to the
    // cookie. Needed for the LIVE PREVIEW: the app runs in an embedded iframe
    // where cookies are partitioned, so after popup sign-in it authenticates with
    // a bearer token instead (see `client.ts` / the `auth` skill). The hook only
    // fires when an Authorization header is present, so the cookie path
    // (deployed apps) is unaffected.
    bearer(),

    // Bridges Better Auth's Set-Cookie into TanStack Start responses. MUST be
    // last so it runs after every other plugin's hooks.
    tanstackStartCookies(),
  ],
});
  });
}

function loadAuth() {
  if (!authInstance) {
    const pending = createAuth();
    authInstance = pending;
    // A transient database/schema outage must not poison this process forever.
    // The current request still receives the failure; a later request retries.
    void pending.catch(() => {
      if (authInstance === pending) authInstance = null;
    });
  }
  return authInstance;
}

export type AuthReadiness = {
  betterAuth: boolean;
  federated: boolean;
  emailPassword: boolean;
  passkeys: boolean;
  twoFactor: boolean;
  accountRecovery: boolean;
};

/** Resolve the actual runtime auth capabilities after schema verification. */
export async function getAuthReadiness(): Promise<AuthReadiness> {
  try {
    await loadAuth();
    const federated = authConfigured && authDeployment.federatedConfigured;
    const emailPassword = authConfigured && emailAndPasswordEnabled;
    const passkeyReady = authConfigured && Boolean(passkeys && activeAuthSchema?.passkey);
    const betterAuth = federated || emailPassword || passkeyReady;
    return {
      betterAuth,
      federated,
      emailPassword,
      passkeys: passkeyReady,
      twoFactor: betterAuth && Boolean(activeAuthSchema?.twoFactor),
      accountRecovery: betterAuth && Boolean(accountMail),
    };
  } catch {
    return { betterAuth: false, federated: false, emailPassword: false, passkeys: false, twoFactor: false, accountRecovery: false };
  }
}

/** Request-lazy Better Auth instance (Workers-safe import). */
export const auth = new Proxy({} as Awaited<ReturnType<typeof createAuth>>, {
  get(_target, prop) {
    if (prop === "then") return undefined;
    if (prop === "handler") {
      return (request: Request) => loadAuth().then((instance) => instance.handler(request));
    }
    if (prop === "api") {
      return new Proxy({}, {
        get(_api, method) {
          if (typeof method !== "string" || method === "then") return undefined;
          return (...args: unknown[]) => loadAuth().then((instance) => {
            const fn = (instance.api as unknown as Record<string, (...inner: unknown[]) => unknown>)[method];
            return fn.apply(instance.api, args);
          });
        },
      });
    }
    return loadAuth().then((instance) => {
      const value = (instance as unknown as Record<PropertyKey, unknown>)[prop];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(instance) : value;
    });
  },
});

export function readSessionToken(): string | null {
  return getCookie(SESSION_TOKEN_COOKIE) ?? null;
}

// Re-exported for convenience; the array lives in the dependency-free
// `providers.ts` so the client can import it too.
export { GROK_PROVIDERS } from "./providers";
