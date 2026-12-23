import { readFile } from "node:fs/promises";
import { parseApiDirectory } from "./connector-directory.ts";
import { parseComponentCatalog } from "./component-catalog.ts";
import { httpStatusFromMessage, sharedIntegrationCircuits, type CircuitRegistry } from "./integration-resilience.ts";

const API_GURU_URL = "https://api.apis.guru/v2/list.json";
const PIPEDREAM_API = "https://api.github.com/repos/PipedreamHQ/pipedream";
const TTL_MS = 6 * 60 * 60_000;
const FAILURE_TTL_MS = 10 * 60_000;
const MAX_API_BYTES = 24_000_000;
const MAX_TREE_BYTES = 8_000_000;
const MAX_ROOT_BYTES = 2_000_000;
const USER_AGENT = "AdrianMindOS-IntegrationCatalog/1.0";

type CatalogStatus = "live" | "cached" | "bundled";
type CacheEntry<T> = { expiresAt: number; checkedAt: string; value: T; status: CatalogStatus; warning?: string };
export type ComponentCatalogResult = {
  ok: true;
  catalog: ReturnType<typeof parseComponentCatalog>;
  source: "Pipedream GitHub public catalog";
  status: CatalogStatus;
  checkedAt: string;
  warning?: string;
};
export type ApiDirectoryResult = {
  ok: true;
  catalog: ReturnType<typeof parseApiDirectory>;
  source: "APIs.guru public catalog";
  status: CatalogStatus;
  checkedAt: string;
  warning?: string;
};
export type NpmIntegrationPackage = {
  name: string;
  version: string;
  description: string;
  keywords: string[];
  npmUrl: string;
  repositoryUrl: string | null;
};
export type NpmIntegrationSearchResult = {
  ok: true;
  query: string;
  items: NpmIntegrationPackage[];
  total: number;
  offset: number;
  hasMore: boolean;
  status: "live" | "cached";
  checkedAt: string;
  warning?: string;
};
type Failure = { ok: false; error: string };

const cache = new Map<string, CacheEntry<unknown>>();

/** Read the Retry-After header attached to a thrown catalog error, if any. */
function catalogRetryAfter(error: unknown): string | null {
  return error instanceof Error && "retryAfterHeader" in error
    ? (error as Error & { retryAfterHeader?: string | null }).retryAfterHeader ?? null
    : null;
}

/** Read the HTTP status attached to a thrown catalog error, if any. */
function catalogHttpStatus(error: unknown): number | null {
  return error instanceof Error && "httpStatus" in error
    ? (error as Error & { httpStatus?: number | null }).httpStatus ?? null
    : null;
}

async function readJson(url: string, maxBytes: number, request: typeof fetch = fetch): Promise<unknown> {
  const response = await request(url, {
    method: "GET",
    headers: {
      accept: "application/json",
      "user-agent": USER_AGENT,
      "x-github-api-version": "2022-11-28",
    },
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok || !response.body) {
    const failure = new Error("Catalog source returned HTTP " + response.status + ".") as Error & { retryAfterHeader?: string | null; httpStatus?: number };
    failure.httpStatus = response.status;
    failure.retryAfterHeader = response.status === 429 ? response.headers?.get("retry-after") ?? null : null;
    throw failure;
  }
  // The status line arrived: a later body break, oversize body or bad JSON is a
  // shape defect from a live host, not a transport outage.
  const answered = (message: string) => Object.assign(new Error(message), { answered: true });
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > maxBytes) throw answered("Catalog source exceeded its response-size limit.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let body = "", size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw answered("Catalog source exceeded its response-size limit.");
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") throw error;
    throw error instanceof Error && (error as Error & { answered?: boolean }).answered ? error : answered(error instanceof Error ? error.message : "Catalog source body could not be read.");
  } finally {
    reader.releaseLock();
  }
  try { return JSON.parse(body) as unknown; }
  catch { throw answered("Catalog source returned invalid JSON."); }
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function safeSha(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
}
function checkedCache<T>(key: string, refresh: boolean): CacheEntry<T> | null {
  const entry = cache.get(key) as CacheEntry<T> | undefined;
  if (!entry) return null;
  if (!refresh && entry.expiresAt > Date.now()) {
    return { ...entry, status: entry.status === "live" ? "cached" : entry.status };
  }
  return null;
}
function store<T>(key: string, value: T, status: CatalogStatus, warning?: string, ttl = TTL_MS): CacheEntry<T> {
  const entry: CacheEntry<T> = { value, status, warning, checkedAt: new Date().toISOString(), expiresAt: Date.now() + ttl };
  cache.set(key, entry);
  if (cache.size > 8) cache.delete(cache.keys().next().value!);
  return entry;
}
async function bundled<T>(path: string, parse: (value: unknown) => T): Promise<T> {
  const raw = await readFile(new URL(path, import.meta.url), "utf8");
  return parse(JSON.parse(raw) as unknown);
}

async function fetchComponents(request: typeof fetch = fetch) {
  const head = object(await readJson(PIPEDREAM_API + "/commits/master", 300_000, request));
  const commitSha = head.sha;
  const commit = object(head.commit);
  const commitTree = object(commit.tree);
  const rootTreeSha = commitTree.sha;
  if (!safeSha(commitSha) || !safeSha(rootTreeSha)) throw new Error("Pipedream returned an invalid commit or tree identity.");
  const root = object(await readJson(PIPEDREAM_API + "/git/trees/" + rootTreeSha, MAX_ROOT_BYTES, request));
  const rootEntries = Array.isArray(root.tree) ? root.tree.map(object) : [];
  const components = rootEntries.find(row => row.path === "components" && row.type === "tree");
  const componentsTreeSha = components?.sha;
  if (root.truncated === true || !safeSha(componentsTreeSha)) throw new Error("Pipedream component root tree was incomplete.");
  const tree = object(await readJson(PIPEDREAM_API + "/git/trees/" + componentsTreeSha, MAX_TREE_BYTES, request));
  const rows = Array.isArray(tree.tree) ? tree.tree.map(object) : [];
  if (tree.truncated === true || tree.sha !== componentsTreeSha || rows.length < 100) throw new Error("Pipedream component catalogue was incomplete; previous snapshot retained.");
  const entries = rows.filter(row => row.type === "tree").map(row => ({ slug: row.path, tree: row.sha }));
  if (entries.some(row => typeof row.slug !== "string" || !/^[a-zA-Z0-9_.-]{1,100}$/.test(row.slug) || row.slug === "." || row.slug === ".." || !safeSha(row.tree)) ||
      new Set(entries.map(row => row.slug)).size !== entries.length) throw new Error("Pipedream returned invalid component metadata.");
  return parseComponentCatalog({
    source: "https://github.com/PipedreamHQ/pipedream",
    commit: commitSha,
    tree: componentsTreeSha,
    entries,
  });
}

async function fetchApis(request: typeof fetch = fetch) {
  const raw = object(await readJson(API_GURU_URL, MAX_API_BYTES, request));
  const entries: Array<{ id: string; title: string; category: string; logo: string; specification: string; description?: string; version?: string }> = [];
  for (const [id, value] of Object.entries(raw)) {
    const versions = object(object(value).versions);
    const preferred = object(versions[String(object(value).preferred || "")]);
    const info = object(preferred.info);
    const specification = preferred.swaggerUrl;
    if (typeof specification !== "string" || !specification.startsWith("https://api.apis.guru/v2/specs/")) continue;
    const rawLogo = object(info["x-logo"]).url;
    const logo = typeof rawLogo === "string" && rawLogo.startsWith("https://api.apis.guru/v2/cache/logo/") && !rawLogo.includes("no-logo") ? rawLogo : "";
    const categories = info["x-apisguru-categories"];
    entries.push({
      id: id.slice(0, 400),
      title: (typeof info.title === "string" ? info.title : id).slice(0, 240),
      category: Array.isArray(categories) ? categories.filter(x => typeof x === "string").join(", ").slice(0, 120) : "",
      description: (typeof info.description === "string" ? info.description : "").slice(0, 1000),
      version: (typeof info.version === "string" ? info.version : "").slice(0, 80),
      logo,
      specification,
    });
    if (entries.length >= 30_000) break;
  }
  if (!entries.length) throw new Error("APIs.guru returned an empty catalogue.");
  entries.sort((a, b) => a.id.localeCompare(b.id, "en"));
  return parseApiDirectory({ entries });
}

async function componentFallback(warning: string, request: typeof fetch | undefined) {
  const key = "pipedream-components";
  const previous = request ? undefined : cache.get(key) as CacheEntry<ReturnType<typeof parseComponentCatalog>> | undefined;
  if (previous) return { ok: true as const, catalog: previous.value, source: "Pipedream GitHub public catalog" as const, status: "cached" as const, checkedAt: previous.checkedAt, warning };
  try {
    const catalog = await bundled("../../../public/catalog/pipedream-components.json", parseComponentCatalog);
    const entry = request ? { checkedAt: new Date().toISOString() } : store(key, catalog, "bundled", warning, FAILURE_TTL_MS);
    return { ok: true as const, catalog, source: "Pipedream GitHub public catalog" as const, status: "bundled" as const, checkedAt: entry.checkedAt, warning };
  } catch {
    return { ok: false as const, error: "No valid live or bundled component catalogue is available." };
  }
}

/**
 * Record a live catalog answer on the breaker. Only a transport failure, a
 * rate limit/5xx status or an explicitly retried-read failure is an outage; a
 * non-retryable refusal (404/400/422) or a malformed/oversize 2xx body means
 * the catalog host answered, so a half-open trial lease is released instead.
 */
function recordCatalogFailure(circuits: CircuitRegistry | null | undefined, key: string, error: Error, warning: string) {
  if (!circuits) return;
  const status = catalogHttpStatus(error) ?? httpStatusFromMessage(warning) ?? 0;
  // A body break, oversize body or bad JSON after a 2xx status line is an answered
  // malformed reply, even if the transport's message mentions a network error.
  const answeredError = status === 0 && (error as Error & { answered?: boolean }).answered === true;
  const timedOut = error.name === "TimeoutError";
  const retryable = !answeredError && (timedOut || status === 408 || status === 429 || status >= 500 || /rate limit|timeout|timed out|abort|network|fetch failed/i.test(warning));
  if (retryable) {
    circuits.failure(key, { status: status > 0 ? status : null, retryAfterHeader: catalogRetryAfter(error) });
  } else {
    circuits.success(key);
  }
}

export async function readLiveComponentCatalog(options: { refresh?: boolean; fetchImpl?: typeof fetch; circuits?: CircuitRegistry } = {}): Promise<ComponentCatalogResult | Failure> {
  const key = "pipedream-components";
  const request = options.fetchImpl ?? fetch;
  const cached = options.fetchImpl ? null : checkedCache<ReturnType<typeof parseComponentCatalog>>(key, options.refresh === true);
  if (cached) return { ok: true, catalog: cached.value, source: "Pipedream GitHub public catalog", status: cached.status, checkedAt: cached.checkedAt, warning: cached.warning };
  const circuits = options.circuits ?? (options.fetchImpl ? undefined : sharedIntegrationCircuits);
  if (circuits) {
    const admission = circuits.admit(key);
    if (!admission.allowed) {
      return componentFallback("The live component catalog is paused after repeated upstream failures. Next attempt after " + (admission.retryAt ?? "a later time") + ".", options.fetchImpl);
    }
  }
  try {
    const catalog = await fetchComponents(request);
    circuits?.success(key);
    const entry = store(key, catalog, "live");
    return { ok: true, catalog, source: "Pipedream GitHub public catalog", status: entry.status, checkedAt: entry.checkedAt };
  } catch (error) {
    const warning = error instanceof Error ? error.message : "The live component catalog is unavailable.";
    recordCatalogFailure(circuits, key, error instanceof Error ? error : new Error(warning), warning);
    return componentFallback(warning, options.fetchImpl);
  }
}

async function apiFallback(warning: string, request: typeof fetch | undefined) {
  const key = "apis-guru";
  const previous = request ? undefined : cache.get(key) as CacheEntry<ReturnType<typeof parseApiDirectory>> | undefined;
  if (previous) return { ok: true as const, catalog: previous.value, source: "APIs.guru public catalog" as const, status: "cached" as const, checkedAt: previous.checkedAt, warning };
  try {
    const catalog = await bundled("../../../public/catalog/apis.json", parseApiDirectory);
    const entry = request ? { checkedAt: new Date().toISOString() } : store(key, catalog, "bundled", warning, FAILURE_TTL_MS);
    return { ok: true as const, catalog, source: "APIs.guru public catalog" as const, status: "bundled" as const, checkedAt: entry.checkedAt, warning };
  } catch {
    return { ok: false as const, error: "No valid live or bundled API directory is available." };
  }
}

export async function readLiveApiDirectory(options: { refresh?: boolean; fetchImpl?: typeof fetch; circuits?: CircuitRegistry } = {}): Promise<ApiDirectoryResult | Failure> {
  const key = "apis-guru";
  const request = options.fetchImpl ?? fetch;
  const cached = options.fetchImpl ? null : checkedCache<ReturnType<typeof parseApiDirectory>>(key, options.refresh === true);
  if (cached) return { ok: true, catalog: cached.value, source: "APIs.guru public catalog", status: cached.status, checkedAt: cached.checkedAt, warning: cached.warning };
  const circuits = options.circuits ?? (options.fetchImpl ? undefined : sharedIntegrationCircuits);
  if (circuits) {
    const admission = circuits.admit(key);
    if (!admission.allowed) {
      return apiFallback("The API specification directory is paused after repeated upstream failures. Next attempt after " + (admission.retryAt ?? "a later time") + ".", options.fetchImpl);
    }
  }
  try {
    const catalog = await fetchApis(request);
    circuits?.success(key);
    const entry = store(key, catalog, "live");
    return { ok: true, catalog, source: "APIs.guru public catalog", status: entry.status, checkedAt: entry.checkedAt };
  } catch (error) {
    const warning = error instanceof Error ? error.message : "The API specification directory is unavailable.";
    recordCatalogFailure(circuits, key, error instanceof Error ? error : new Error(warning), warning);
    return apiFallback(warning, options.fetchImpl);
  }
}


function safeNpmRepository(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 500) return null;
  const raw = value.replace(/^git\+/, "").replace(/\.git$/, "");
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.hostname !== "github.com" || url.username || url.password || url.search || url.hash) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length < 2 || !/^[A-Za-z0-9_.-]+$/.test(parts[0]) || !/^[A-Za-z0-9_.-]+$/.test(parts[1])) return null;
    return "https://github.com/" + parts[0] + "/" + parts[1];
  } catch { return null; }
}

/**
 * Query the public NPM search index by package name, description and keywords.
 * It returns metadata and links only. Package tarballs are never downloaded or executed.
 */
export async function searchPublicNpmIntegrations(
  query: string,
  offset = 0,
  options: { refresh?: boolean; fetchImpl?: typeof fetch; circuits?: CircuitRegistry } = {},
): Promise<NpmIntegrationSearchResult | Failure> {
  const needle = query.trim().replace(/\s+/g, " ");
  if (needle.length < 2 || needle.length > 120 || /\p{Cc}/u.test(needle) ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 500) {
    return { ok: false, error: "Enter at least two searchable characters and a valid package result page." };
  }
  const request = options.fetchImpl ?? fetch;
  const key = "npm-search:" + needle.toLowerCase() + ":" + offset;
  const cached = options.fetchImpl ? null : checkedCache<{items:NpmIntegrationPackage[];total:number;offset:number;hasMore:boolean}>(key, options.refresh === true);
  if (cached) return { ok:true, query:needle, ...cached.value, status:"cached", checkedAt:cached.checkedAt, warning:cached.warning };
  const url = new URL("https://registry.npmjs.org/-/v1/search");
  url.searchParams.set("text", needle);
  url.searchParams.set("size", "20");
  url.searchParams.set("from", String(offset));
  const circuits = options.circuits ?? (options.fetchImpl ? undefined : sharedIntegrationCircuits);
  const circuitKey = "npm-registry-search";
  if (circuits) {
    const admission = circuits.admit(circuitKey);
    if (!admission.allowed) {
      const paused = "The NPM search registry is paused after repeated upstream failures. Next attempt after " + (admission.retryAt ?? "a later time") + ".";
      const previousPaused = options.fetchImpl ? null : cache.get(key) as CacheEntry<{items:NpmIntegrationPackage[];total:number;offset:number;hasMore:boolean}> | undefined;
      if (previousPaused) return { ok:true, query:needle, ...previousPaused.value, status:"cached", checkedAt:previousPaused.checkedAt, warning:paused };
      return { ok:false, error:paused };
    }
  }
  try {
    const raw = object(await readJson(url.href, 3_000_000, request));
    const rows = Array.isArray(raw.objects) ? raw.objects.map(object) : [];
    const items: NpmIntegrationPackage[] = [];
    for (const row of rows) {
      const pkg = object(row.package);
      const name = typeof pkg.name === "string" ? pkg.name.trim() : "";
      if (name.length > 214 || !/^(?:@[a-z0-9_.-]+\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)) continue;
      const version = typeof pkg.version === "string" ? pkg.version.slice(0, 80) : "";
      const description = typeof pkg.description === "string" ? pkg.description.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().slice(0, 500) : "";
      const keywords = Array.isArray(pkg.keywords) ? pkg.keywords.filter((x): x is string => typeof x === "string").map(x => x.replace(/\p{Cc}/gu," ").trim().slice(0,60)).filter(Boolean).slice(0,12) : [];
      const npmUrl = "https://www.npmjs.com/package/" + name;
      const repositoryUrl = safeNpmRepository(object(pkg.links).repository);
      items.push({ name, version, description, keywords, npmUrl, repositoryUrl });
    }
    const total = typeof raw.total === "number" && Number.isSafeInteger(raw.total) && raw.total >= 0 ? raw.total : items.length;
    const value = { items, total, offset, hasMore: offset + items.length < total };
    circuits?.success(circuitKey);
    const entry = options.fetchImpl ? { checkedAt:new Date().toISOString() } : store(key, value, "live");
    return { ok:true, query:needle, ...value, status:"live", checkedAt:entry.checkedAt };
  } catch (error) {
    const warning = error instanceof Error ? error.message : "The public NPM package search is unavailable.";
    recordCatalogFailure(circuits, circuitKey, error instanceof Error ? error : new Error(warning), warning);
    const previous = options.fetchImpl ? null : cache.get(key) as CacheEntry<{items:NpmIntegrationPackage[];total:number;offset:number;hasMore:boolean}> | undefined;
    if (previous) return { ok:true, query:needle, ...previous.value, status:"cached", checkedAt:previous.checkedAt, warning:error instanceof Error?error.message:"NPM search is unavailable." };
    return { ok:false, error:error instanceof Error?error.message:"The public NPM package search is unavailable." };
  }
}
