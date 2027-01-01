/**
 * Per-request cryptographic CSP nonce Nitro middleware (BUG-298).
 * Auto-registered by Nitro v3 via `serverDir: "./server"` in vite.config.ts.
 * Rewrites HTML document responses to inject a fresh nonce into `<script>` tags
 * and sets a strict `Content-Security-Policy` header without `'unsafe-inline'` in `script-src`.
 */
import {
  buildDocumentCspHeader,
  createScriptNonceInjector,
  generateCspNonce,
  shouldApplyDocumentNonceCsp,
} from "../../src/lib/security/csp-nonce";

interface CspNonceEvent {
  url: URL;
  req: { method: string; headers: Headers };
}

export default async function cspNonceMiddleware(
  event: CspNonceEvent,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  const result = await next();
  if (!(result instanceof Response) || !result.body) return result;
  if (result.headers.get("content-encoding")) return result;
  if (!shouldApplyDocumentNonceCsp(event.url.pathname, result.headers.get("content-type"))) {
    return result;
  }

  const nonce = generateCspNonce();
  const injector = createScriptNonceInjector(nonce);
  const transformed = result.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        for (const out of injector.push(chunk)) controller.enqueue(out);
      },
      flush(controller) {
        for (const out of injector.flush()) controller.enqueue(out);
      },
    }),
  );

  const headers = new Headers(result.headers);
  headers.delete("content-length");
  headers.set("content-security-policy", buildDocumentCspHeader(nonce));
  headers.set("cache-control", "private, no-store");
  headers.set("x-csp-nonce-applied", "1");

  return new Response(transformed, {
    status: result.status,
    statusText: result.statusText,
    headers,
  });
}
