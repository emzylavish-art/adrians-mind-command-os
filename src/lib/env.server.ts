export function env(key: string): string | undefined {
  const v = process.env[key]?.trim();
  return v || undefined;
}

/**
 * Workspace preview vs hosted deployment. The deployer writes GROK_PROJECT_ID
 * on publish; Vercel preview/production contexts are hosted even if that value
 * is missing. Vercel's local development mode remains a local preview.
 */
export function isWorkspacePreview(processEnv: NodeJS.ProcessEnv = process.env): boolean {
  const vercelEnvironment = processEnv.VERCEL_ENV?.trim().toLowerCase();
  const hostedVercel = Boolean(processEnv.VERCEL?.trim()) && vercelEnvironment !== "development";
  const hostedEnvironment = hostedVercel || vercelEnvironment === "preview" || vercelEnvironment === "production";
  if (vercelEnvironment === "development") return true;
  return !processEnv.GROK_PROJECT_ID?.trim() && !hostedEnvironment;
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
