/**
 * Server-only voice key resolution. Never log or return the raw key to clients.
 */
import { existsSync, readFileSync } from "node:fs";

export const XAI_VOICE_SECRETS_PATH = "/home/box/.secrets/xai_voice.env";
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/** Read `XAI_VOICE_API_KEY=...` from the box secrets file. */
export function readVoiceSecretsFile(path: string = XAI_VOICE_SECRETS_PATH): string | undefined {
  if (typeof path !== "string") return undefined;
  const trimmedPath = path.trim();
  if (!trimmedPath || !existsSync(trimmedPath)) return undefined;
  let body: string;
  try {
    body = readFileSync(trimmedPath, "utf8");
  } catch {
    return undefined;
  }
  const normalizedBody = body.charCodeAt(0) === 0xfeff ? body.slice(1) : body;
  for (const line of normalizedBody.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^(?:export\s+)?(?:XAI_VOICE_API_KEY|VOICE_API_KEY)=(.*)$/);
    if (!match) continue;
    let value = match[1]!.trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1).trim();
    }
    if (!value || CONTROL_CHAR_RE.test(value)) continue;
    return value;
  }
  return undefined;
}

/**
 * Prefer process env, then box secrets file. Never prints the value.
 */
export function resolveVoiceApiKey(
  env: Record<string, string | undefined> = process.env,
  secretsPath: string = XAI_VOICE_SECRETS_PATH,
): string | undefined {
  const safeEnv = env && typeof env === "object" ? env : undefined;
  const primary = typeof safeEnv?.XAI_VOICE_API_KEY === "string" ? safeEnv.XAI_VOICE_API_KEY.trim() : "";
  if (primary && !CONTROL_CHAR_RE.test(primary)) return primary;
  const legacy = typeof safeEnv?.VOICE_API_KEY === "string" ? safeEnv.VOICE_API_KEY.trim() : "";
  if (legacy && !CONTROL_CHAR_RE.test(legacy)) return legacy;
  const fromFile = readVoiceSecretsFile(secretsPath);
  if (fromFile) {
    if (safeEnv) {
      try {
        safeEnv.XAI_VOICE_API_KEY = fromFile;
      } catch {
        // Ignore read-only or frozen env objects.
      }
    }
    return fromFile;
  }
  return undefined;
}

export function voiceKeyConfigured(env: Record<string, string | undefined> = process.env, secretsPath?: string): boolean {
  return Boolean(resolveVoiceApiKey(env, secretsPath));
}
