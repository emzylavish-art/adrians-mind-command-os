import { createHash } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { resolveAndPinMcpHostname, type DnsLookupFn } from "./mcp/http-dns-pin.ts";
import { researchSummary, type ResearchDepth, type ResearchEvidenceReport, type ResearchResult, type ResearchSource } from "./research.ts";
import { isInspectedSource, mergeSourceObservations } from "./research-evidence-merge.ts";
import { sharedIntegrationCircuits, type CircuitRegistry } from "./integration-resilience.ts";

/** Process-wide fallback key; owner callers pass owner:<id>:research:source. */
export const RESEARCH_SOURCE_CIRCUIT_KEY = "research:source";

/** Domain refusals that say nothing about upstream health; never counted as breaker failures. */
const NON_UPSTREAM_SOURCE_ERROR = /^(?:Source URL is not a public web page\.|Source address is not publicly accessible\.|This source format cannot be inspected\.|Source exceeds the inspection size limit\.|No readable supporting passage was found\.|Source redirected too many times\.|The source answered but its body could not be read\.)/;

const MAX_SOURCE_BYTES = 128_000;
type SourceResponse = { status: number; type: string; location: string | null; text: string; retryAfter?: string | null };
export type SourceFetcher = (url: URL, address: string, signal: AbortSignal) => Promise<SourceResponse>;

/** No cookies, provider credentials, or automatic redirects are forwarded to source sites. */
const pinnedSourceFetch: SourceFetcher = (url, address, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) { reject(new Error("Source inspection stopped.")); return; }
  const client = url.protocol === "https:" ? https : http;
  const request = client.request({
    protocol: url.protocol, hostname: address, servername: url.hostname,
    port: url.port || (url.protocol === "https:" ? 443 : 80),
    path: `${url.pathname}${url.search}`, method: "GET",
    headers: { Host: url.host, Accept: "text/html,text/plain;q=0.9", "User-Agent": "AdrianMindResearch/1.0" },
  }, (response) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const markAnswered = (error: Error) => Object.assign(error, { statusReceived: true });
    response.on("data", (part: Buffer) => {
      size += part.length;
      if (size > MAX_SOURCE_BYTES) { request.destroy(new Error("Source exceeds the inspection size limit.")); return; }
      chunks.push(part);
    });
    response.on("error", (error) => reject(markAnswered(error)));
    response.on("end", () => resolve({ status: response.statusCode ?? 0, type: String(response.headers["content-type"] ?? ""), location: typeof response.headers.location === "string" ? response.headers.location : null, text: Buffer.concat(chunks).toString("utf8"), retryAfter: typeof response.headers["retry-after"] === "string" ? response.headers["retry-after"] : null }));
  });
  const abort = () => request.destroy(new Error("Source inspection stopped."));
  signal.addEventListener("abort", abort, { once: true });
  request.on("error", reject);
  request.on("close", () => signal.removeEventListener("abort", abort));
  request.end();
});

export function sourcePassage(html: string, query: string): string {
  const plain = html.replace(/<(script|style|noscript|nav|footer|header)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ").replace(/&(?:nbsp|amp|lt|gt|quot|apos);/gi, (s) => ({ "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" })[s.toLowerCase()] ?? " ")
    .replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim();
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])].slice(0, 20);
  const sentences = plain.match(/[^.!?]+[.!?]?/g) ?? [plain];
  const ranked = sentences.map((text, index) => ({ text: text.trim(), index, score: terms.filter((term) => text.toLowerCase().includes(term)).length }))
    .filter((item) => item.text.length >= 35).sort((a, b) => b.score - a.score || a.index - b.index);
  return ranked.slice(0, 2).sort((a, b) => a.index - b.index).map((item) => item.text).join(" ").slice(0, 900);
}

export async function inspectResearchSource(source: ResearchSource, options: {
  signal?: AbortSignal; fetchSource?: SourceFetcher; lookup?: DnsLookupFn; now?: () => Date;
  circuits?: CircuitRegistry | null; circuitKey?: string;
} = {}): Promise<ResearchSource> {
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(6_000)]) : AbortSignal.timeout(6_000);
  // Injected fetchSource without a registry (tests) stays exempt; production uses the shared breaker.
  const circuits = options.circuits === undefined
    ? (options.fetchSource ? null : sharedIntegrationCircuits)
    : options.circuits;
  const circuitKey = options.circuitKey ?? RESEARCH_SOURCE_CIRCUIT_KEY;
  const admitted = circuits ? circuits.admit(circuitKey) : null;
  if (admitted && !admitted.allowed) {
    const paused: ResearchSource = {
      ...source, status: "inaccessible", at: (options.now?.() ?? new Date()).toISOString(),
      error: "Source inspection is paused after repeated upstream failures. Nothing was fetched. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".",
      fetchedAt: null, contentHash: null, latestCheck: undefined,
    };
    return mergeSourceObservations([source], [paused])[0];
  }
  try {
    let url = new URL(source.url);
    for (let redirects = 0; redirects <= 2; redirects++) {
      if (signal.aborted) throw new Error("Source inspection stopped.");
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || (url.port && !["80", "443"].includes(url.port))) throw new Error("Source URL is not a public web page.");
      const pin = await resolveAndPinMcpHostname(url.hostname, options.lookup);
      if (!pin.ok) throw new Error("Source address is not publicly accessible.");
      let response: SourceResponse;
      try {
        response = await (options.fetchSource ?? pinnedSourceFetch)(url, pin.pinnedAddress, signal);
      } catch (error) {
        // A transport error before any status line is an outage. A body that
        // breaks after the status line arrived is the source answering badly.
        if (error instanceof Error && "statusReceived" in error) throw new Error("The source answered but its body could not be read.");
        throw error;
      }
      if ([301, 302, 303, 307, 308].includes(response.status) && response.location) { url = new URL(response.location, url); continue; }
      if (response.status < 200 || response.status >= 300) {
        const failure = new Error(`Source returned HTTP ${response.status}.`) as Error & { retryAfterHeader?: string | null };
        failure.retryAfterHeader = response.status === 429 ? response.retryAfter ?? null : null;
        throw failure;
      }
      if (!/^text\/(?:html|plain)\b/i.test(response.type)) throw new Error("This source format cannot be inspected.");
      if (Buffer.byteLength(response.text) > MAX_SOURCE_BYTES) throw new Error("Source exceeds the inspection size limit.");
      const excerpt = sourcePassage(response.text, source.query);
      if (excerpt.length < 35) throw new Error("No readable supporting passage was found.");
      const at = (options.now?.() ?? new Date()).toISOString();
      circuits?.success(circuitKey);
      return { ...source, status: "inspected", excerpt, at, fetchedAt: at, contentHash: createHash("sha256").update(response.text).digest("hex"), finalUrl: url.href, error: undefined, latestCheck: undefined };
    }
    throw new Error("Source redirected too many times.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Source inspection failed.";
    // Upstream signals count: HTTP 429/5xx, transport/timeout; caller aborts and domain refusals do not.
    const statusMatch = /^Source returned HTTP (\d{3})\./.exec(message);
    const upstreamStatus = statusMatch ? Number(statusMatch[1]) : null;
    const isUpstream = upstreamStatus !== null
      ? (upstreamStatus === 429 || upstreamStatus === 408 || upstreamStatus >= 500)
      : (!NON_UPSTREAM_SOURCE_ERROR.test(message) && !(message === "Source inspection stopped." && options.signal?.aborted === true));
    const retryAfterHeader = error instanceof Error && "retryAfterHeader" in error ? (error as Error & { retryAfterHeader?: string | null }).retryAfterHeader ?? null : null;
    if (circuits) {
      if (isUpstream) circuits.failure(circuitKey, { status: upstreamStatus, retryAfterHeader });
      // Everything else here (a non-retryable 4xx refusal, 2xx format/size or
      // excerpt defects, a caller abort, a policy refusal) means the source
      // answered or the caller stopped: release any half-open trial lease.
      else circuits.success(circuitKey);
    }
    const failed: ResearchSource = { ...source, status: "inaccessible", at: (options.now?.() ?? new Date()).toISOString(), error: message, fetchedAt: null, contentHash: null, latestCheck: undefined };
    return mergeSourceObservations([source], [failed])[0];
  }
}

/** Extractive report: evidence and unresolved conflicts remain explicit; no model verification is invented. */
export function buildEvidenceReport(result: ResearchResult, depth: ResearchDepth, createdAt = new Date().toISOString()): ResearchEvidenceReport {
  const evidence = result.evidence ?? [];
  const inspected = evidence.filter(isInspectedSource);
  const findings: ResearchEvidenceReport["findings"] = inspected.map((source) => ({ text: source.excerpt, sourceUrls: [source.url], status: "source-excerpt" }));
  // Preserve the answer without implying every returned link supports every sentence.
  if (result.providerAnswer) findings.push({ text: result.providerAnswer, sourceUrls: [], status: "provider-synthesis" });
  const citationUrls = new Set([...result.citations, ...evidence].map((citation) => citation.url));
  for (const claim of result.claims ?? []) {
    const sourceUrls = [...new Set(claim.sourceUrls.filter((url) => citationUrls.has(url)))];
    if (claim.text.trim() && sourceUrls.length) findings.push({ text: claim.text, sourceUrls, status: "provider-synthesis" });
  }
  const conflicts: ResearchEvidenceReport["conflicts"] = inspected.filter((source) => /\b(?:however|contrary|disput|inconsistent|conflict|limitation|not supported)\w*/i.test(source.excerpt))
    .map((source) => ({ text: source.excerpt, sourceUrls: [source.url], status: "requires-review" }));
  const steps = result.steps ?? [{ query: "", ok: result.ok, count: result.citations.length, status: "succeeded" as const }];
  const domains = new Set(evidence.map((source) => { try { return new URL(source.finalUrl ?? source.url).hostname.replace(/^www\./, ""); } catch { return ""; } }).filter(Boolean));
  return {
    version: 1, depth, createdAt, findings, conflicts, sourceDomains: domains.size,
    attemptedQueries: steps.filter((step) => step.status !== "unattempted").length,
    unattemptedQueries: steps.filter((step) => step.status === "unattempted").length,
    uncertainties: [
      ...(evidence.some((source) => !isInspectedSource(source)) ? ["Some sources are discovered links, search snippets, or inaccessible pages; their claims are not verified."] : []),
      ...(evidence.some((source) => source.latestCheck) ? ["Some passages are retained from earlier checks. A later lookup did not reverify them; inspect the original capture and latest check separately."] : []),
      ...(result.attempts?.some((step) => !step.ok) ? ["Failed research attempts are retained separately from earlier successful search coverage."] : []),
      ...(result.providerAnswer ? ["Provider synthesis is preserved separately from source excerpts. Only explicit provider-cited claims carry links; those links have not been independently verified as supporting the claim."] : []),
      ...(conflicts.length ? ["Qualifying or conflicting passages require review; matching wording is not proof that two sources contradict each other."] : []),
      "Different domains do not establish independent evidence. No exhaustive contradiction assessment or factual verification is claimed.",
      ...steps.filter((step) => !step.ok).map((step) => `${step.status === "unattempted" ? "Not attempted" : "Unresolved search"}: ${step.query}`),
    ],
  };
}

export async function enrichResearchResult(result: ResearchResult, query: string, depth: ResearchDepth, options: Parameters<typeof inspectResearchSource>[1] & { beforeInspect?: () => Promise<boolean> } = {}): Promise<ResearchResult> {
  const evidence: ResearchSource[] = result.citations.map((citation) => result.evidence?.find((item) => item.url === citation.url) ?? { ...citation, query, status: "discovered", excerpt: "", fetchedAt: null, contentHash: null });
  let inspectionStopped = false;
  if (depth !== "quick") {
    const signal = options?.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
    const max = depth === "deep" ? 8 : 4;
    // Two simultaneous public-page reads, at most eight pages, each with a bounded body and deadline.
    for (let offset = 0; offset < Math.min(max, evidence.length) && !signal.aborted; offset += 2) {
      if (options.beforeInspect && !await options.beforeInspect().catch(() => false)) { inspectionStopped = true; break; }
      if (signal.aborted) { inspectionStopped = true; break; }
      const inspected = await Promise.all(evidence.slice(offset, Math.min(offset + 2, max)).map((source) => inspectResearchSource(source, { ...options, signal })));
      evidence.splice(offset, inspected.length, ...inspected);
    }
  }
  const displayedUrls = new Set(evidence.map(item => item.url));
  evidence.push(...(result.evidence ?? []).filter(item => !displayedUrls.has(item.url)));
  const enriched = { ...result, evidence: mergeSourceObservations([], evidence) };
  const report = buildEvidenceReport(enriched, depth);
  if (inspectionStopped) report.uncertainties.push("Additional source inspection stopped at the authorization or emergency-stop boundary. Remaining sources were not opened.");
  return { ...enriched, summary: enriched.ok ? researchSummary(enriched) : enriched.summary, report };
}
