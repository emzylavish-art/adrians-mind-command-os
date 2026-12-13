export function env(key: string): string | undefined {
  const v = process.env[key]?.trim();
  return v || undefined;
}

/**
 * Workspace preview vs deployed app. The deployer writes GROK_PROJECT_ID on
 * every publish; the sandbox preview never has it. Single source of truth for
 * the split — gate audience, gate endpoints and connector-token semantics all
 * key off this predicate.
 */
export function isWorkspacePreview(processEnv: NodeJS.ProcessEnv = process.env): boolean {
  // The sandbox preview has no deployer project ID or Vercel deployment context.
  // A hosted preview/production deployment must never inherit the sandbox client.
  return !processEnv.GROK_PROJECT_ID?.trim() && !processEnv.VERCEL?.trim() && !processEnv.VERCEL_ENV?.trim();
}

/**
 * Server-only Postgres URL for durable mind/auth storage.
 * Prefer `DATABASE_URL`; fall back to Vercel/Supabase `POSTGRES_URL`.
 * Never log the returned value. Never import from client code.
 */
export function resolveDatabaseUrl(
  processEnv: NodeJS.ProcessEnv = process.env,
): string | undefined {
  for (const key of ["DATABASE_URL", "POSTGRES_URL"] as const) {
    const value = processEnv[key]?.trim();
    if (value) return value;
  }
  return undefined;
}
