import { randomBytes } from "node:crypto";

const SAMEORIGIN_FRAMES = new Set([
  "/apps/social/index.html",
  "/apps/gpt-wrapper/index.html",
]);

export function generateCspNonce(): string {
  return randomBytes(16).toString("base64");
}

/** Strict document CSP using a per-request cryptographic nonce (no `'unsafe-inline'` in `script-src`). */
export function buildDocumentCspHeader(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: data:",
    "connect-src 'self' https: wss:",
    "worker-src 'self' blob:",
    "frame-src 'self' https:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function shouldApplyDocumentNonceCsp(pathname: string, contentType: string | null): boolean {
  if (!contentType || !contentType.toLowerCase().includes("text/html")) return false;
  if (pathname === "/api" || pathname.startsWith("/api/")) return false;
  if (SAMEORIGIN_FRAMES.has(pathname)) return false;
  return true;
}

const SCRIPT_PREFIX = "<script";

/**
 * Chunk-boundary-safe streaming injector that adds `nonce="<nonce>"` to every
 * `<script ...>` opening tag lacking a `nonce=` attribute, without rewriting
 * text inside `<script>...</script>` bodies.
 */
export function createScriptNonceInjector(nonce: string): {
  push(chunk: Uint8Array): Uint8Array[];
  flush(): Uint8Array[];
} {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let carry = "";
  let inScriptBody = false;

  const transformBuffer = (isFlush: boolean): string => {
    let out = "";
    let i = 0;

    while (i < carry.length) {
      if (inScriptBody) {
        const lower = carry.slice(i).toLowerCase();
        const closeIdx = lower.indexOf("</script");
        if (closeIdx === -1) {
          if (isFlush) {
            out += carry.slice(i);
            i = carry.length;
          } else {
            const keep = Math.min(carry.length - i, 7);
            const emitEnd = carry.length - keep;
            out += carry.slice(i, emitEnd);
            carry = carry.slice(emitEnd);
            return out;
          }
        } else {
          const absClose = i + closeIdx;
          const gtIdx = carry.indexOf(">", absClose);
          if (gtIdx === -1) {
            if (isFlush) {
              out += carry.slice(i);
              i = carry.length;
            } else {
              out += carry.slice(i, absClose);
              carry = carry.slice(absClose);
              return out;
            }
          } else {
            out += carry.slice(i, gtIdx + 1);
            i = gtIdx + 1;
            inScriptBody = false;
          }
        }
        continue;
      }

      const lt = carry.indexOf("<", i);
      if (lt === -1) {
        out += carry.slice(i);
        i = carry.length;
        break;
      }

      out += carry.slice(i, lt);
      const rest = carry.slice(lt);
      const restLower = rest.toLowerCase();

      if (!isFlush && rest.length < SCRIPT_PREFIX.length && SCRIPT_PREFIX.startsWith(restLower)) {
        carry = rest;
        return out;
      }

      if (!restLower.startsWith(SCRIPT_PREFIX)) {
        out += "<";
        i = lt + 1;
        continue;
      }

      const nextChar = rest[SCRIPT_PREFIX.length];
      if (!isFlush && nextChar === undefined) {
        carry = rest;
        return out;
      }

      if (nextChar !== undefined && !/[\s>/]/.test(nextChar)) {
        out += "<";
        i = lt + 1;
        continue;
      }

      // Scan forward to closing `>` respecting quoted attribute values.
      let quote: string | null = null;
      let gt = -1;
      for (let j = SCRIPT_PREFIX.length; j < rest.length; j += 1) {
        const ch = rest[j]!;
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === ">") {
          gt = j;
          break;
        }
      }

      if (gt === -1) {
        if (isFlush) {
          out += rest;
          i = carry.length;
          break;
        }
        carry = rest;
        return out;
      }

      const tag = rest.slice(0, gt + 1);
      const hasNonce = /\snonce\s*=/i.test(tag);
      const patched = hasNonce ? tag : `<script nonce="${nonce}"${tag.slice(SCRIPT_PREFIX.length)}`;
      out += patched;
      i = lt + gt + 1;
      if (!tag.endsWith("/>")) {
        inScriptBody = true;
      }
    }

    carry = "";
    return out;
  };

  return {
    push(chunk: Uint8Array): Uint8Array[] {
      carry += decoder.decode(chunk, { stream: true });
      const text = transformBuffer(false);
      return text ? [encoder.encode(text)] : [];
    },
    flush(): Uint8Array[] {
      carry += decoder.decode();
      const text = transformBuffer(true);
      return text ? [encoder.encode(text)] : [];
    },
  };
}
