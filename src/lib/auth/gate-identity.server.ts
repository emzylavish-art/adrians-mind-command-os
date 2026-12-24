import {
  importJWK,
  jwtVerify,
  type JWK,
  type JWTVerifyGetKey,
} from "jose";
import { env, isWorkspacePreview } from "../env.server.ts";
import { sharedIntegrationCircuits, type CircuitRegistry } from "../mind/integration-resilience.ts";

/** Process-wide key: the gate JWKS endpoint is shared by every request on the origin. */
export const GATE_JWKS_CIRCUIT_KEY = "gate-identity:jwks";

export const GATE_IDENTITY_HEADER = "x-grok-identity";
export const GATE_JWKS_PATH = "/__gate/identity-key";

const JWKS_CACHE_TTL_MS = 300_000;
const PREVIEW_AUDIENCE = "preview";
export const PREVIEW_GATE_ORIGIN = "http://127.0.0.1:6014";
const FALLBACK_EMAIL_DOMAIN = "viewer.grok.invalid";
const FALLBACK_NAME = "Grok user";

export type GateIdentity = {
  sub: string;
  email: string | null;
  name: string | null;
  teamId: string | null;
};

export type GateJwks = { keys: JWK[] };

export type JwksFetch = (url: string) => Promise<GateJwks | null>;

export function gateIdentityEnabled(): boolean {
  return env("VITE_AUTH_ENABLED") !== "false";
}

export function gateTokenAudience(): string {
  if (isWorkspacePreview()) return PREVIEW_AUDIENCE;
  return `app:${env("GROK_PROJECT_ID")}`;
}

export async function defaultJwksFetch(
  url: string,
  circuits: CircuitRegistry | null = sharedIntegrationCircuits,
): Promise<GateJwks | null> {
  // When the breaker is open, fail closed immediately instead of stalling the
  // request for the full 5 s timeout; cached keys (see below) still verify.
  if (circuits) {
    const admitted = circuits.admit(GATE_JWKS_CIRCUIT_KEY);
    if (!admitted.allowed) return null;
  }
  try {
    const res = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      if (circuits && (res.status === 429 || res.status >= 500 || res.status === 408)) {
        circuits.failure(GATE_JWKS_CIRCUIT_KEY, { status: res.status, retryAfterHeader: res.status === 429 ? res.headers?.get("retry-after") ?? null : null });
      } else {
        // A non-retryable refusal (403/404) still means the JWKS host answered.
        circuits?.success(GATE_JWKS_CIRCUIT_KEY);
      }
      return null;
    }
    let body: GateJwks | null;
    try {
      body = (await res.json()) as GateJwks | null;
    } catch (caught) {
      if (caught instanceof Error && caught.name === "TimeoutError") {
        // Our own 5 s deadline aborted the body read: an upstream timeout, not
        // a malformed answer, so record a failure rather than releasing the trial.
        circuits?.failure(GATE_JWKS_CIRCUIT_KEY, { status: null });
        return null;
      }
      body = null;
    }
    if (!Array.isArray(body?.keys)) {
      // A 2xx reply with an unusable key set is a malformed answer, not an outage.
      circuits?.success(GATE_JWKS_CIRCUIT_KEY);
      return null;
    }
    circuits?.success(GATE_JWKS_CIRCUIT_KEY);
    return body;
  } catch {
    circuits?.failure(GATE_JWKS_CIRCUIT_KEY, { status: null });
    return null;
  }
}

const jwksCache = new Map<string, { jwks: GateJwks; fetchedAt: number }>();

export function gateKeyResolver(
  url: string,
  jwksFetch: JwksFetch = defaultJwksFetch,
  now: () => number = Date.now,
): JWTVerifyGetKey {
  return async (protectedHeader) => {
    const kid =
      typeof protectedHeader.kid === "string" ? protectedHeader.kid : undefined;
    const findKey = (jwks: GateJwks): JWK | undefined =>
      jwks.keys.find(
        (k) =>
          k.kty === "OKP" && k.crv === "Ed25519" && (!kid || k.kid === kid),
      );

    let entry = jwksCache.get(url);
    let refreshAttempted = false;
    if (!entry || now() - entry.fetchedAt > JWKS_CACHE_TTL_MS) {
      refreshAttempted = true;
      const jwks = await jwksFetch(url);
      if (jwks) {
        entry = { jwks, fetchedAt: now() };
        jwksCache.set(url, entry);
      } else if (entry) {
        // Never keep trusting a signing key beyond the cache's declared TTL.
        // Another request may have refreshed this URL while our fetch was in
        // flight; prefer that newer entry rather than deleting it on a stale
        // request's failed refresh.
        const latest = jwksCache.get(url);
        if (latest && latest.fetchedAt > entry.fetchedAt) {
          entry = latest;
        } else {
          entry = undefined;
          jwksCache.delete(url);
        }
      }
    }

    let key = entry ? findKey(entry.jwks) : undefined;
    if (!key && !refreshAttempted) {
      const jwks = await jwksFetch(url);
      if (jwks) {
        entry = { jwks, fetchedAt: now() };
        jwksCache.set(url, entry);
        key = findKey(jwks);
      }
    }
    if (!key) {
      throw new Error("no gate identity key matches the token kid");
    }
    return importJWK(key, "EdDSA");
  };
}

export type VerifyGateIdentityTokenOptions = {
  issuer: string;
  audience: string;
  getKey: JWTVerifyGetKey;
};

export async function verifyGateIdentityToken(
  token: string,
  options: VerifyGateIdentityTokenOptions,
): Promise<GateIdentity | null> {
  try {
    const { payload } = await jwtVerify(token, options.getKey, {
      algorithms: ["EdDSA"],
      issuer: options.issuer,
      audience: options.audience,
      requiredClaims: ["sub", "iat", "exp"],
      maxTokenAge: "10 minutes",
    });
    const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
    if (!sub) return null;
    return {
      sub,
      email: typeof payload.email === "string" ? payload.email : null,
      name: typeof payload.name === "string" ? payload.name : null,
      teamId: typeof payload.team_id === "string" ? payload.team_id : null,
    };
  } catch {
    return null;
  }
}

type GateEndpoints = { issuer: string; jwksUrl: string };

export function resolveGateEndpoints(headers: Headers): GateEndpoints | null {
  const explicit = env("GROK_GATE_ORIGIN");
  if (explicit) {
    const origin = explicit.replace(/\/+$/, "");
    return { issuer: origin, jwksUrl: `${origin}${GATE_JWKS_PATH}` };
  }

  if (isWorkspacePreview()) {
    return {
      issuer: PREVIEW_GATE_ORIGIN,
      jwksUrl: `${PREVIEW_GATE_ORIGIN}${GATE_JWKS_PATH}`,
    };
  }

  const xf = headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = (xf || headers.get("host") || "")
    .split(":")[0]
    ?.trim()
    .toLowerCase();
  if (!host) return null;

  let issuer: string | null = null;
  if (
    host === "app-builder-testing.com" ||
    host.endsWith(".app-builder-testing.com")
  ) {
    issuer = "https://gate.app-builder-testing.com";
  } else if (host === "grok.me" || host.endsWith(".grok.me")) {
    issuer = "https://gate.grok.me";
  }
  if (!issuer) return null;

  return { issuer, jwksUrl: `${issuer}${GATE_JWKS_PATH}` };
}

export type GateLinkedAccount = { providerId: string; accountId: string };

export function sessionBoundToGateIdentity(
  accounts: readonly GateLinkedAccount[],
  identitySub: string,
  gateProviderId: string,
): boolean {
  return accounts.some(
    (account) =>
      account.providerId === gateProviderId &&
      account.accountId === identitySub,
  );
}

export async function gateIdentityFromHeaders(
  headers: Headers,
  jwksFetch?: JwksFetch,
): Promise<GateIdentity | null> {
  if (!gateIdentityEnabled()) return null;
  const token = headers.get(GATE_IDENTITY_HEADER)?.trim();
  if (!token) return null;
  const endpoints = resolveGateEndpoints(headers);
  if (!endpoints) return null;
  return verifyGateIdentityToken(token, {
    issuer: endpoints.issuer,
    audience: gateTokenAudience(),
    getKey: gateKeyResolver(endpoints.jwksUrl, jwksFetch),
  });
}

export type GateUserInfo = {
  id: string;
  email: string;
  emailVerified: boolean;
  name: string;
};

export function gateIdentityUserInfo(identity: GateIdentity): GateUserInfo {
  return {
    id: identity.sub,
    email: (
      identity.email ?? `${identity.sub}@${FALLBACK_EMAIL_DOMAIN}`
    ).toLowerCase(),
    emailVerified: Boolean(identity.email),
    name: identity.name ?? FALLBACK_NAME,
  };
}
