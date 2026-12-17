import { resolveDatabaseUrl, isWorkspacePreview } from "../env.server.ts";
import { PREVIEW_CLIENT_ID } from "./preview.ts";

export type AuthDeploymentConfig = {
  workspacePreview: boolean;
  enabled: boolean;
  clientId?: string;
  clientSecret?: string;
  databaseUrl?: string;
  baseURL?: string;
  betterAuthSecret?: string;
  storageReady: boolean;
  federatedConfigured: boolean;
};

/**
 * Resolve the only supported auth modes.
 * - Workspace preview may use the public preview client id, but its secret must
 *   be injected at runtime; no client secret is committed to source.
 * - Hosted Better Auth requires a canonical HTTPS origin, durable Postgres, and
 *   a stable signing secret. Federated login additionally requires a per-app
 *   client id and secret. Supabase Auth can remain an independent sign-in path.
 */
function isCanonicalAuthBaseURL(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      && url.pathname === "/" && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export function resolveAuthDeployment(processEnv: NodeJS.ProcessEnv = process.env): AuthDeploymentConfig {
  const read = (key: string): string | undefined => {
    const value = processEnv[key]?.trim();
    return value || undefined;
  };
  const workspacePreview = isWorkspacePreview(processEnv);
  const enabled = read("VITE_AUTH_ENABLED")?.toLowerCase() !== "false";
  const clientId = read("GROK_AUTH_CLIENT_ID") ?? (workspacePreview ? PREVIEW_CLIENT_ID : undefined);
  const clientSecret = read("GROK_AUTH_CLIENT_SECRET");
  const databaseUrl = resolveDatabaseUrl(processEnv);
  const baseURL = read("BETTER_AUTH_URL");
  const betterAuthSecret = read("BETTER_AUTH_SECRET");
  const storageReady = workspacePreview || Boolean(databaseUrl && isCanonicalAuthBaseURL(baseURL) && betterAuthSecret && betterAuthSecret.length >= 32);
  return {
    workspacePreview,
    enabled,
    ...(clientId ? { clientId } : {}),
    ...(clientSecret ? { clientSecret } : {}),
    ...(databaseUrl ? { databaseUrl } : {}),
    ...(baseURL ? { baseURL } : {}),
    ...(betterAuthSecret ? { betterAuthSecret } : {}),
    storageReady,
    federatedConfigured: enabled && Boolean(clientId && clientSecret) && storageReady,
  };
}
