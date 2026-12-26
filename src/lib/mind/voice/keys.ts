/**
 * Server-only voice key resolution. Never log or return the raw key to clients.
 */
import { readFileSync, statSync } from "node:fs";

export const XAI_VOICE_SECRETS_PATH = "/home/box/.secrets/xai_voice.env";
const MAX_SECRETS_FILE_BYTES = 64 * 1024;
const MAX_SECRETS_LINES = 1024;
export const MAX_SECRETS_PATH_CHARS = 4_096;
export const MAX_VOICE_API_KEY_CHARS = 1_024;
/** Reject controls, whitespace, C1/BiDi, and non-ASCII so Bearer headers never fail ByteString validation. */
const INVALID_KEY_CHAR_RE = /[^\u0021-\u007e]/;
const INVALID_PATH_CHAR_RE = /[\u0000-\u001f\u007f]/;

function safeReadEnvString(env: Record<string, string | undefined> | undefined, key: string): string {
  if (!env) return "";
  try {
    const val = env[key];
    if (typeof val !== "string" || val.length > MAX_VOICE_API_KEY_CHARS) return "";
    return val.trim();
  } catch {
    return "";
  }
}

/** Read `XAI_VOICE_API_KEY=...` from the box secrets file. */
export function readVoiceSecretsFile(path: string = XAI_VOICE_SECRETS_PATH): string | undefined {
  if (typeof path !== "string" || path.length > MAX_SECRETS_PATH_CHARS) return undefined;
  const trimmedPath = path.trim();
  if (!trimmedPath || INVALID_PATH_CHAR_RE.test(trimmedPath)) return undefined;
  let body: string;
  try {
    const st = statSync(trimmedPath);
    if (!st.isFile() || st.size > MAX_SECRETS_FILE_BYTES) return undefined;
    body = readFileSync(trimmedPath, "utf8");
  } catch {
    return undefined;
  }
  const normalizedBody = body.charCodeAt(0) === 0xfeff ? body.slice(1) : body;
  const lines = normalizedBody.split(/\r?\n/, MAX_SECRETS_LINES);
  const limit = Math.min(lines.length, MAX_SECRETS_LINES);
  for (let i = 0; i < limit; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^(?:export\s+)?(?:XAI_VOICE_API_KEY|VOICE_API_KEY)=(.*)$/);
    if (!match) continue;
    let value = match[1]!.trim();
    const quoted =
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")));
    if (quoted) {
      value = value.slice(1, -1).trim();
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    if (!value || value.length > MAX_VOICE_API_KEY_CHARS || INVALID_KEY_CHAR_RE.test(value)) continue;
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
  const safeEnv = env && typeof env === "object" && !Array.isArray(env) ? env : undefined;
  const primary = safeReadEnvString(safeEnv, "XAI_VOICE_API_KEY");
  if (primary && !INVALID_KEY_CHAR_RE.test(primary)) return primary;
  const legacy = safeReadEnvString(safeEnv, "VOICE_API_KEY");
  if (legacy && !INVALID_KEY_CHAR_RE.test(legacy)) return legacy;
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
