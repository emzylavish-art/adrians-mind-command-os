import { normalizeDirectoryQuery, parseRegistryPage, registryPageUrl, type RemoteListing } from "./connector-directory.ts";
type Page = { ok: true; items: RemoteListing[]; cursor: string } | { ok: false; error: string };
const cache = new Map<string, { expires: number; value: Extract<Page, { ok: true }> }>();

/** Fixed public origin and bounded page. No account tokens, arbitrary URLs or connector execution. */
export async function fetchPublicRegistryPage(query: string, cursor: string, request: typeof fetch = fetch, updatedSince?: string): Promise<Page> {
  const needle = normalizeDirectoryQuery(query);
  if (needle.length > 0 && Array.from(needle).length < 3) return { ok: false, error: "Enter at least three characters for registry name search." };
  if (needle.length > 200 || cursor.length > 600 || (updatedSince !== undefined && (updatedSince.length > 40 || !Number.isFinite(Date.parse(updatedSince)) || Date.parse(updatedSince) < Date.now() - 90 * 24 * 60 * 60_000 || Date.parse(updatedSince) > Date.now() + 60_000))) return { ok: false, error: "Invalid MCP Registry cursor or update timestamp." };
  const url = registryPageUrl(needle, cursor, updatedSince);
  const key = url.href;
  const cached = request === fetch ? cache.get(key) : undefined;
  if (cached && cached.expires > Date.now()) return cached.value;
  try {
    const response = await request(url, { method: "GET", headers: { accept: "application/json" }, redirect: "error", credentials: "omit", signal: AbortSignal.timeout(10000) });
    if (!response.ok || !response.body) return { ok: false, error: "The official MCP Registry could not be reached." };
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let length = 0, body = "";
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        length += chunk.value.byteLength;
        if (length > 2_000_000) { await reader.cancel(); return { ok: false, error: "The registry page exceeded its safe size limit." }; }
        body += decoder.decode(chunk.value, { stream: true });
      }
      body += decoder.decode();
    } finally { reader.releaseLock(); }
    const page = parseRegistryPage(JSON.parse(body));
    const value = { ok: true as const, items: page.items, cursor: page.cursor };
    if (request === fetch) {
      if (cache.size >= 128) cache.delete(cache.keys().next().value!);
      cache.set(key, { expires: Date.now() + 60_000, value });
    }
    return value;
  } catch { return { ok: false, error: "The official MCP Registry is unavailable. Retry the same page." }; }
}
