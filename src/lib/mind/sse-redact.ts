/**
 * Nyx v0.13.9 chunk-split-safe SSE holdback redactor.
 * Buffers (longest_secret_len - 1) trailing characters (minimum 64 chars)
 * and holds back unterminated prefix/Bearer tokens so secrets split across
 * SSE chunk boundaries (even longer than the holdback window) never leak.
 */

export const SAFE_MIDSTREAM_ERROR = "The model stream ended unexpectedly. Retry when ready.";
export const MAX_ACTIVE_TOKEN_HOLD = 4096;

const KNOWN_SECRET_ENV_KEYS = [
  "OPENROUTER_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "GROQ_KEY",
  "XAI_API_KEY",
  "XAI_VOICE_API_KEY",
  "NVIDIA_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "TAVILY_API_KEY",
  "GITHUB_TOKEN",
  "NOTION_TOKEN",
  "NOTION_API_KEY",
  "BETTER_AUTH_SECRET",
] as const;

const PREFIX_TOKEN_RE = /\b(?:sk-|gsk_|xai-|AIza|ghp_|gho_|hf_|r8_|nvapi-|csk-|pplx-|tvly-|eyJ)[A-Za-z0-9._-]+/gi;
const BEARER_RE = /\bBearer\s+[^\s"',;)]+/gi;
const TRAILING_BEARER_RE = /\bBearer\s+[^\s"',;)]*$/i;
const KNOWN_TOKEN_PREFIXES = [
  "sk-",
  "gsk_",
  "xai-",
  "aiza",
  "ghp_",
  "gho_",
  "hf_",
  "r8_",
  "nvapi-",
  "csk-",
  "pplx-",
  "tvly-",
  "eyj",
] as const;

function isTokenChar(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 46 ||
    c === 95 ||
    c === 45
  );
}

export function collectEnvSecrets(env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {}): string[] {
  const out = new Set<string>();
  for (const key of KNOWN_SECRET_ENV_KEYS) {
    const val = env[key];
    if (typeof val === "string" && val.length >= 8) out.add(val);
  }
  for (const [key, val] of Object.entries(env)) {
    if (typeof val !== "string" || val.length < 12) continue;
    if (/(?:_API_KEY|_SECRET|_TOKEN)$/i.test(key)) out.add(val);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

export function redactSecretsText(text: string, secrets: readonly string[] = []): string {
  if (!text) return text;
  let result = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 6 && result.includes(secret)) {
      result = result.split(secret).join("[redacted]");
    }
  }
  result = result.replace(BEARER_RE, "Bearer [redacted]");
  result = result.replace(PREFIX_TOKEN_RE, "[redacted]");
  return result;
}

/**
 * Redacts only secrets that are guaranteed complete (terminated before EOF
 * or unextendable by any longer known secret) so streaming chunks never
 * redact just a prefix and leak the trailing bytes of a split token.
 */
function redactCompletedSecrets(text: string, secrets: readonly string[], longestSecret: number): string {
  if (!text) return text;
  let result = text;
  for (const secret of secrets) {
    if (!secret || secret.length < 6) continue;
    if (longestSecret === 0 || secret.length === longestSecret) {
      if (result.includes(secret)) result = result.split(secret).join("[redacted]");
      continue;
    }
    let out = "";
    let cursor = 0;
    while (cursor < result.length) {
      const idx = result.indexOf(secret, cursor);
      if (idx === -1) {
        out += result.slice(cursor);
        break;
      }
      if (idx + longestSecret <= result.length) {
        out += result.slice(cursor, idx) + "[redacted]";
        cursor = idx + secret.length;
      } else {
        out += result.slice(cursor);
        break;
      }
    }
    result = out;
  }
  result = result.replace(BEARER_RE, (match, offset: number, source: string) =>
    offset + match.length < source.length ? "Bearer [redacted]" : match,
  );
  result = result.replace(PREFIX_TOKEN_RE, (match, offset: number, source: string) =>
    offset + match.length < source.length ? "[redacted]" : match,
  );
  return result;
}

/**
 * Returns the earliest index at the tail of `text` belonging to an active,
 * unterminated secret prefix or Bearer authorization header.
 */
function trailingUnsafeStart(text: string): number {
  let earliest = text.length;
  const bearerMatch = TRAILING_BEARER_RE.exec(text);
  if (bearerMatch && bearerMatch.index < earliest) {
    earliest = bearerMatch.index;
  }
  let p = text.length;
  while (p > 0 && isTokenChar(text[p - 1]!)) p -= 1;
  if (p < text.length) {
    const tailLower = text.slice(p).toLowerCase();
    for (const prefix of KNOWN_TOKEN_PREFIXES) {
      if (tailLower.startsWith(prefix)) {
        if (p < earliest) earliest = p;
        break;
      }
    }
  }
  return earliest;
}

export type SseHoldbackRedactor = {
  holdbackChars: number;
  push: (chunk: string) => string;
  flush: () => string;
};

export function createSseHoldbackRedactor(secrets: readonly string[] = []): SseHoldbackRedactor {
  const filtered = [...new Set(secrets.filter((s) => typeof s === "string" && s.length >= 6))].sort(
    (a, b) => b.length - a.length,
  );
  const longestSecret = filtered[0]?.length ?? 0;
  const holdbackChars = Math.max(longestSecret > 0 ? longestSecret - 1 : 0, 64);
  let buffer = "";

  return {
    holdbackChars,
    push(chunk: string) {
      if (!chunk) return "";
      buffer += chunk;
      if (buffer.length <= holdbackChars) return "";

      buffer = redactCompletedSecrets(buffer, filtered, longestSecret);
      if (buffer.length <= holdbackChars) return "";

      let activeStart = trailingUnsafeStart(buffer);
      // Bounded-memory valve: collapse interior of an abnormally huge unterminated token
      // while preserving prefix + tail so it still redacts cleanly on delimiter or flush().
      if (activeStart < buffer.length && buffer.length - activeStart > MAX_ACTIVE_TOKEN_HOLD) {
        const keepHead = Math.min(16, buffer.length - activeStart);
        const keepTail = Math.max(holdbackChars, 32);
        if (buffer.length - activeStart > keepHead + keepTail) {
          buffer = buffer.slice(0, activeStart + keepHead) + buffer.slice(buffer.length - keepTail);
          activeStart = trailingUnsafeStart(buffer);
        }
      }

      let emitLen = Math.min(buffer.length - holdbackChars, activeStart);
      // Avoid splitting a UTF-16 surrogate pair at the emit boundary.
      if (emitLen > 0) {
        const lastCode = buffer.charCodeAt(emitLen - 1);
        if (lastCode >= 0xd800 && lastCode <= 0xdbff) emitLen -= 1;
      }
      if (emitLen <= 0) return "";
      const safe = buffer.slice(0, emitLen);
      buffer = buffer.slice(emitLen);
      return safe;
    },
    flush() {
      if (!buffer) return "";
      const safe = redactSecretsText(buffer, filtered);
      buffer = "";
      return safe;
    },
  };
}
