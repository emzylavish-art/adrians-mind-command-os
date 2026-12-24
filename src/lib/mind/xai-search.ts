import { resolveXaiInferenceApiKey } from "./media/xai-key.ts";
import { isTimeoutAbort } from "./turn-timeouts.ts";
import { normalizeCitations, researchSnippets, type ResearchCitation, type ResearchResult, type ResearchAnswer } from "./research.ts";
import type { CircuitRegistry } from "./integration-resilience.ts";

const RESPONSES_URL = "https://api.x.ai/v1/responses";
export const SEARCH_MODEL = "grok-4.7";
export const MAX_XAI_SEARCH_RESPONSE_BYTES = 500_000;

function publicError(value: string): string {
  return value.replace(/xai-[A-Za-z0-9_-]+/g, "[key]").replace(/\s+/g, " ").trim().slice(0, 240);
}

function titleFor(url: string, raw: unknown): string {
  const title = typeof raw === "string" ? raw.trim() : "";
  if (title && !/^https?:/i.test(title) && !/^\d+$/.test(title) && title.length > 2) return title.slice(0, 200);
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, "");
    const path = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname.replace(/\/$/, "") : "";
    return `${host}${path}`.slice(0, 80);
  } catch {
    return "Source";
  }
}

function preferDirect(citations: ResearchCitation[]): ResearchCitation[] {
  const direct = citations.filter((item) => {
    try {
      const host = new URL(item.url).hostname;
      return host !== "t.co" && host !== "r.jina.ai" && !host.endsWith(".jina.ai");
    } catch {
      return false;
    }
  });
  return direct.length ? direct : citations;
}

function collectHits(body: unknown): { title: string; url: string }[] {
  if (!body || typeof body !== "object") return [];
  const record = body as Record<string, unknown>;
  const hits: { title: string; url: string }[] = [];
  if (Array.isArray(record.citations)) {
    for (const item of record.citations) {
      if (typeof item === "string") hits.push({ title: titleFor(item, ""), url: item });
      else if (item && typeof item === "object") {
        const row = item as { url?: unknown; title?: unknown };
        if (typeof row.url === "string") hits.push({ title: titleFor(row.url, row.title), url: row.url });
      }
    }
  }
  const output = Array.isArray(record.output) ? record.output : [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const annotations = (block as { annotations?: unknown }).annotations;
      if (!Array.isArray(annotations)) continue;
      for (const annotation of annotations) {
        if (!annotation || typeof annotation !== "object") continue;
        const row = annotation as { url?: unknown; title?: unknown };
        if (typeof row.url === "string") hits.push({ title: titleFor(row.url, row.title), url: row.url });
      }
    }
  }
  return hits;
}


// xAI uses Python character indices. Convert Unicode code points to JS string offsets.
function textOffsets(text: string): number[] {
  const offsets = [0];
  let offset = 0;
  for (const character of text) {
    offset += character.length;
    offsets.push(offset);
  }
  return offsets;
}

/** Preserve provider text and annotation offsets as attributed, unverified evidence. */
export function extractResearchAnswer(body: unknown): ResearchAnswer {
  if (!body || typeof body !== "object") return { text: "", annotations: [] };
  const output = (body as { output?: unknown }).output;
  const chunks: string[] = [];
  const annotations: ResearchAnswer["annotations"] = [];
  let offset = 0;
  for (const item of Array.isArray(output) ? output : []) {
    const content = item && typeof item === "object" ? (item as { content?: unknown }).content : undefined;
    for (const block of Array.isArray(content) ? content : []) {
      if (!block || typeof block !== "object") continue;
      const row = block as { text?: unknown; annotations?: unknown };
      if (typeof row.text !== "string" || !row.text) continue;
      const text = row.text.slice(0, Math.max(0, 16000 - offset));
      if (!text) break;
      const offsets = textOffsets(text);
      for (const annotation of Array.isArray(row.annotations) ? row.annotations : []) {
        if (!annotation || typeof annotation !== "object") continue;
        const a = annotation as { url?: unknown; start_index?: unknown; end_index?: unknown };
        const normalized = normalizeCitations([{ title: "Source", url: a.url }])[0];
        if (!normalized) continue;
        const start = typeof a.start_index === "number" && Number.isInteger(a.start_index) && a.start_index >= 0 && a.start_index < offsets.length ? a.start_index : null;
        const end = start !== null && typeof a.end_index === "number" && Number.isInteger(a.end_index) && a.end_index >= start && a.end_index < offsets.length ? a.end_index : null;
        annotations.push({ url: normalized.url, start: start === null || end === null ? null : offsets[start]! + offset, end: end === null ? null : offsets[end]! + offset });
      }
      chunks.push(text);
      offset += text.length + 2;
    }
  }
  return { text: chunks.join("\n\n"), annotations: annotations.slice(0, 80) };
}

/** Retain only explicit annotated spans; a bibliography alone does not prove claim support. */
export function researchEvidenceFromResponse(body: unknown, citations: ResearchCitation[]): { summary: string; claims: NonNullable<ResearchResult["claims"]> } {
  if (!body || typeof body !== "object") return { summary: "", claims: [] };
  const record = body as { output_text?: unknown; output?: unknown };
  const blocks: { text: string; annotations?: unknown[] }[] = [];
  for (const output of Array.isArray(record.output) ? record.output : []) {
    if (!output || typeof output !== "object" || !Array.isArray(output.content)) continue;
    for (const block of output.content) if (block && typeof block.text === "string") blocks.push({ text: block.text, annotations: Array.isArray(block.annotations) ? block.annotations : [] });
  }
  const summary = typeof record.output_text === "string" ? record.output_text : blocks.map((block) => block.text).join("\n");
  const known = new Set(citations.map((source) => source.url));
  const claims: NonNullable<ResearchResult["claims"]> = [];
  for (const block of blocks) {
    const offsets = textOffsets(block.text);
    for (const raw of block.annotations ?? []) {
      if (!raw || typeof raw !== "object") continue;
      const annotation = raw as { url?: unknown; start_index?: unknown; end_index?: unknown };
      const start = annotation.start_index, end = annotation.end_index;
      const url = normalizeCitations([{ title: "Source", url: annotation.url }])[0]?.url;
      if (!url || !known.has(url) || typeof start !== "number" || typeof end !== "number" || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end >= offsets.length || end <= start) continue;
      const text = block.text.slice(offsets[start], offsets[end]).trim();
      // Provider annotations can cover only the inline reference, rather than the statement.
      if (!text || /^\[.*?\](?:\([^)]*\))?$/.test(text)) continue;
      claims.push({ text, sourceUrls: [url], kind: "provider-cited" });
    }
  }
  return { summary, claims };
}

/** Read provider responses with a strict streaming byte cap before JSON parsing. */
async function readBoundedResponseText(response: Response): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_XAI_SEARCH_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      if (!next.value) continue;
      total += next.value.byteLength;
      if (total > MAX_XAI_SEARCH_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } finally {
    reader.releaseLock();
  }
}

export async function searchWithGrok(
  query: string,
  options: { fetchImpl?: typeof fetch; apiKey?: string; signal?: AbortSignal; beforeDispatch?: () => Promise<string | null>; circuits?: CircuitRegistry; circuitKey?: string } = {},
): Promise<ResearchResult> {
  const text = query.trim();
  if (!text) return { ok: false, configured: false, citations: [], error: "Write what you want researched." };
  const apiKey = options.apiKey ?? resolveXaiInferenceApiKey();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      citations: [],
      error: "No search provider is configured. Nothing was searched and no citations were created.",
    };
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const blocked = await options.beforeDispatch?.();
  if (blocked) return { ok: false, configured: true, citations: [], error: blocked };
  // A search provider that keeps failing is paused until its cooldown; an open
  // circuit makes no request.
  const circuits = options.circuits && options.circuitKey ? options.circuits : null;
  const circuitKey = options.circuitKey ?? "";
  if (circuits) {
    const admitted = circuits.admit(circuitKey);
    if (!admitted.allowed) {
      return {
        ok: false, configured: true, citations: [],
        error: "The search provider is paused after repeated upstream failures. Nothing was searched. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".",
      };
    }
  }
  const requestSignal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(25_000)])
    : AbortSignal.timeout(25_000);
  let response: Response;
  try {
    response = await fetchImpl(RESPONSES_URL, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: SEARCH_MODEL,
        input: [{ role: "user", content: text }],
        tools: [{ type: "web_search" }],
      }),
      signal: requestSignal,
    });
  } catch (caught) {
    // A stop requested by the owner is not an outage; a transport failure or an
    // expired timeout budget is.
    if (!options.signal?.aborted) circuits?.failure(circuitKey, { status: null });
    else if (!isTimeoutAbort(options.signal, options.signal.reason)) circuits?.success(circuitKey);
    else circuits?.failure(circuitKey, { status: null });
    const error = options.signal?.aborted
      ? (isTimeoutAbort(options.signal, options.signal.reason) ? "Search timed out. No citations were created." : "Research stopped. No citations were created.")
      : isTimeoutAbort(requestSignal, caught) ? "Search timed out. No citations were created." : "The search provider did not answer. No citations were created.";
    return { ok: false, configured: true, citations: [], error };
  }
  let raw: string | null;
  let body: unknown;
  try {
    raw = await readBoundedResponseText(response);
    if (raw === null) {
      // The provider answered with an oversize body: a shape defect, not an outage.
      if (response.ok) circuits?.success(circuitKey);
      else if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
      else circuits?.success(circuitKey);
      return { ok: false, configured: true, citations: [], error: "The search provider returned a result that is too large. No citations were created." };
    }
    body = JSON.parse(raw) as unknown;
  } catch (caught) {
    // The response status is already known here: settle the trial on what arrived.
    // An expired timeout budget while reading the body is an upstream outage; a
    // caller stop is not.
    const timedOut = isTimeoutAbort(requestSignal, caught) || (options.signal?.aborted === true && isTimeoutAbort(options.signal, options.signal.reason));
    if (options.signal?.aborted && !timedOut) circuits?.success(circuitKey);
    else if (timedOut) circuits?.failure(circuitKey, { status: null });
    else {
      if (response.ok) circuits?.success(circuitKey);
      else if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
      else circuits?.success(circuitKey);
    }
    const error = options.signal?.aborted
      ? (isTimeoutAbort(options.signal, options.signal.reason) ? "Search timed out. No citations were created." : "Research stopped. No citations were created.")
      : isTimeoutAbort(requestSignal, caught) ? "Search timed out. No citations were created." : "The search provider returned an unreadable result. No citations were created.";
    return { ok: false, configured: true, citations: [], error };
  }
  if (!response.ok) {
    if (response.status === 429 || response.status >= 500 || response.status === 408) circuits?.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
    // A non-retryable refusal still means the search endpoint answered: release any trial lease.
    else circuits?.success(circuitKey);
    const record = body && typeof body === "object" ? (body as { error?: { message?: unknown } | string }) : {};
    const raw = typeof record.error === "string" ? record.error : typeof record.error?.message === "string" ? record.error.message : "";
    return {
      ok: false,
      configured: true,
      citations: [],
      error: publicError(raw || `The search provider returned ${response.status}. No citations were created.`),
    };
  }
  const citations: ResearchCitation[] = preferDirect(normalizeCitations(collectHits(body), { query: text, retrievedAt: new Date().toISOString() }));
  if (!citations.length) {
    // The provider answered 2xx; an empty result set is not an outage.
    circuits?.success(circuitKey);
    return { ok: false, configured: true, citations: [], error: "The search returned no usable sources. No citations were created." };
  }
  const annotatedAnswer = extractResearchAnswer(body);
  const evidence = researchEvidenceFromResponse(body, citations);
  const record = body as Record<string, unknown>;
  const rawUsage = record.usage && typeof record.usage === "object" ? record.usage as Record<string, unknown> : {};
  const token = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  const usage = { prompt_tokens: token(rawUsage.input_tokens ?? rawUsage.prompt_tokens), completion_tokens: token(rawUsage.output_tokens ?? rawUsage.completion_tokens) };
  circuits?.success(circuitKey);
  return { ok: true, configured: true, citations, ...evidence, evidence: researchSnippets([], text, citations),
    steps: [{ query: text, ok: true, count: citations.length, status: "succeeded" }],
    reportedModel: typeof record.model === "string" ? record.model.slice(0, 160) : null,
    usage: usage.prompt_tokens !== undefined || usage.completion_tokens !== undefined ? usage : null, providerAnswer: annotatedAnswer.text || evidence.summary,
    annotatedAnswer, requestId: response.headers.get("x-request-id"), responseId: typeof record.id === "string" ? record.id.slice(0, 200) : null, error: "" };
}
