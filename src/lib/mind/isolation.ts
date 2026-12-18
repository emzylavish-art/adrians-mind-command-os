import { FORBIDDEN_REFS } from "./registry.ts";

export type MindProjectConfig = { mindUrl: string; mindRef: string };

function projectRefFromUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    return /^([a-z0-9]{20})\.supabase\.(?:co|net)$/i.exec(url.hostname)?.[1].toLowerCase() ?? "";
  } catch {
    return "";
  }
}

/**
 * Prefer explicit Mind-specific configuration, then the standard Supabase
 * integration variables used by Vercel's Supabase Marketplace integration.
 * Deriving the ref from the URL keeps the isolation check active even when
 * the deployment has not duplicated SUPABASE_URL into MIND_SUPABASE_URL.
 */
export function resolveMindProjectConfig(env: Record<string, string | undefined>): MindProjectConfig {
  const mindUrl = env.MIND_SUPABASE_URL?.trim() || env.SUPABASE_URL?.trim() || env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";
  const mindRef = env.MIND_SUPABASE_PROJECT_REF?.trim() || projectRefFromUrl(mindUrl);
  return { mindUrl, mindRef };
}

export function guardMindEnv(env: {
  databaseUrl?: string;
  mindUrl?: string;
  mindRef?: string;
}): { ok: true } | { ok: false; error: string } {
  const databaseUrl = env.databaseUrl ?? "";
  const mindUrl = env.mindUrl ?? "";
  const mindRef = env.mindRef ?? "";
  for (const ref of FORBIDDEN_REFS) {
    if (databaseUrl.includes(ref) || mindUrl.includes(ref) || mindRef === ref) {
      return { ok: false, error: "Refused forbidden project " + ref };
    }
  }
  if (mindRef && mindUrl && !mindUrl.includes(mindRef)) {
    return { ok: false, error: "Mind project URL and project ref do not match." };
  }
  return { ok: true };
}
