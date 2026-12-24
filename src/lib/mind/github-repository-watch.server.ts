import { createHash } from "node:crypto";
import { readCappedBody } from "./mcp/http-body.ts";
import { buildEvidenceReport } from "./research-evidence.server.ts";
import { listResearchReports, saveResearchReport } from "./research-library.server.ts";
import type { ResearchCitation, ResearchResult, ResearchRoute, ResearchSource } from "./research.ts";

const API = "https://api.github.com";
const MAX_RESPONSE_BYTES = 500_000;
const USER_AGENT = "AdrianMindOS-RepositoryResearch/1.0";

export type GithubWatchResult = {
  ok: boolean;
  owner: string;
  repo: string;
  report?: ResearchResult;
  error?: string;
  /** ISO time when GitHub's rate limit resets, when the response supplied one. */
  retryAt?: string;
};
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
type WatchDependencies = {
  fetchImpl?: FetchLike;
  save?: typeof saveResearchReport;
  list?: typeof listResearchReports;
  now?: () => Date;
  circuits?: import("./integration-resilience.ts").CircuitRegistry;
  circuitKey?: string;
};
class RateLimitError extends Error {
  retryAt: string | undefined;
  constructor(message: string, retryAt: string | undefined) {
    super(message);
    this.retryAt = retryAt;
  }
}
/** Upstream HTTP failure carrying the real status and any Retry-After header. */
class UpstreamHttpError extends Error {
  status: number;
  retryAfterHeader: string | null;
  constructor(message: string, status: number, retryAfterHeader: string | null) {
    super(message);
    this.status = status;
    this.retryAfterHeader = retryAfterHeader;
  }
}
function rateLimitReset(response: Response, nowMs: number): string | undefined {
  const raw = response.headers.get("x-ratelimit-reset") ?? response.headers.get("retry-after");
  if (!raw) return undefined;
  const value = Number(raw);
  if (Number.isFinite(value) && value > 0) {
    // GitHub sends the reset as Unix seconds; Retry-After may be either seconds or a date.
    const at = value > 1_000_000 ? value * 1000 : nowMs + value * 1000;
    return Number.isFinite(at) && at > nowMs ? new Date(at).toISOString() : undefined;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) && parsed > nowMs ? new Date(parsed).toISOString() : undefined;
}

type RepoMeta = {
  full_name?: unknown;
  html_url?: unknown;
  description?: unknown;
  default_branch?: unknown;
  stargazers_count?: unknown;
  forks_count?: unknown;
  open_issues_count?: unknown;
  archived?: unknown;
  pushed_at?: unknown;
  topics?: unknown;
};
type CommitRow = {
  sha?: unknown;
  html_url?: unknown;
  commit?: { message?: unknown; author?: { date?: unknown } | null } | null;
};
type PullRow = { number?: unknown; title?: unknown; html_url?: unknown; updated_at?: unknown; user?: { login?: unknown } | null; draft?: unknown };
type IssueRow = { number?: unknown; title?: unknown; html_url?: unknown; updated_at?: unknown; user?: { login?: unknown } | null; pull_request?: unknown; state?: unknown };

function safeText(value: unknown, limit = 500): string {
  return typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().slice(0, limit) : "";
}
function safeAnalysis(value: unknown): string {
  if (typeof value !== "string" || value.length > 40_000) return "";
  return value.replace(/\p{Cc}/gu, character => character === "\n" || character === "\t" ? character : " ")
    .replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 30_000);
}
function safeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}
function safeDate(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}
function safeGithubUrl(value: unknown, expectedPrefix: string, fallback: string): string {
  if (typeof value !== "string") return fallback;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "github.com" && (url.pathname === expectedPrefix || url.pathname.startsWith(expectedPrefix.endsWith("/") ? expectedPrefix : expectedPrefix + "/"))
      ? url.href : fallback;
  } catch { return fallback; }
}
function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
function reportKey(owner: string, repo: string): string {
  return `GitHub repository watch: ${owner}/${repo}`;
}
function slugParts(value: string): { owner: string; repo: string } | null {
  const match = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100})$/.exec(value.trim());
  if (!match || match[2] === "." || match[2] === ".." || match[2].endsWith(".git")) return null;
  return { owner: match[1].toLowerCase(), repo: match[2].toLowerCase() };
}
async function readApi<T>(url: string, signal: AbortSignal, fetchImpl: FetchLike, nowMs = Date.now()): Promise<T> {
  const response = await fetchImpl(url, {
    method: "GET",
    redirect: "error",
    signal,
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": USER_AGENT,
    },
  });
  const capped = await readCappedBody(response, MAX_RESPONSE_BYTES, { signal });
  if (!capped.ok) throw new Error("GitHub returned a response larger than the research limit.");
  const text = capped.text;
  if (!response.ok) {
    if (response.status === 403 || response.status === 429) {
      const retryAt = rateLimitReset(response, nowMs);
      throw new RateLimitError(
        retryAt
          ? `GitHub public API rate limit or access policy prevented this repository check. Retry after ${retryAt}.`
          : "GitHub public API rate limit or access policy prevented this repository check. Retry after the reset window.",
        retryAt,
      );
    }
    if (response.status === 404) throw new UpstreamHttpError("The repository is private or does not exist at this public GitHub address.", 404, null);
    throw new UpstreamHttpError("GitHub public API returned HTTP " + response.status + ".",
      response.status, response.status === 429 ? response.headers.get("retry-after") : (response.status >= 500 || response.status === 408 ? response.headers.get("retry-after") : null));
  }
  try { return JSON.parse(text) as T; }
  catch { throw new Error("GitHub returned invalid JSON. No report was saved."); }
}

function source(
  title: string, url: string, query: string, excerpt: string, at: string, providerId: string,
): ResearchSource {
  return {
    title, url, query, status: "inspected", excerpt: excerpt.slice(0, 900),
    fetchedAt: at, at, contentHash: sha256(excerpt), providerId,
    routeFingerprint: providerId,
  };
}

/**
 * Read-only public GitHub snapshot. It never clones, writes, opens a PR, or calls a model.
 * A successful snapshot is stored in the existing owner-scoped Research Library.
 */
export async function inspectGithubRepository(
  input: { repository: string; accountOwnerId: string; projectId?: string | null; signal?: AbortSignal; analysis?: unknown; analysisModel?: unknown; analysisRequestId?: unknown; analysisSources?: unknown },
  deps: WatchDependencies = {},
): Promise<GithubWatchResult> {
  const accountOwnerId = input.accountOwnerId.trim();
  if (!accountOwnerId || accountOwnerId.length > 200 || /\p{Cc}/u.test(accountOwnerId)) {
    return { ok: false, owner: "", repo: "", error: "A verified Adrian Mind OS account is required before saving repository research." };
  }
  const analysis = input.analysis === undefined ? "" : safeAnalysis(input.analysis);
  if (input.analysis !== undefined && (!analysis || typeof input.analysis !== "string" || input.analysis.length > 40_000)) {
    return { ok: false, owner: "", repo: "", error: "The local research synthesis is empty or exceeds the 40,000-character save limit." };
  }
  const analysisModel = safeText(input.analysisModel, 200);
  const analysisRequestId = safeText(input.analysisRequestId, 200);
  const parts = slugParts(input.repository);
  if (!parts) return { ok: false, owner: "", repo: "", error: "Enter a public GitHub repository as owner/repository." };
  const { owner, repo } = parts;
  const label = `${owner}/${repo}`;
  const question = reportKey(owner, repo);
  const clock = deps.now?.() ?? new Date();
  const at = clock.toISOString();
  const nowMs = clock.getTime();
  const signal = input.signal ?? AbortSignal.timeout(25_000);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const apiRoot = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  // A GitHub API outage or repeated rate limiting pauses repository watches
  // per owner; a caller-requested abort is not an upstream failure.
  const circuits = deps.circuits && deps.circuitKey ? deps.circuits : null;
  const circuitKey = deps.circuitKey ?? "";
  if (circuits) {
    const admitted = circuits.admit(circuitKey);
    if (!admitted.allowed) {
      return {
        ok: false,
        owner,
        repo,
        error: "GitHub repository watch is paused after repeated upstream failures. Nothing was read. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".",
        ...(admitted.retryAt ? { retryAt: admitted.retryAt } : {}),
      };
    }
  }
  let upstreamAnswered = false;
  try {
    const [metadata, commits, pulls, issues] = await Promise.all([
      readApi<RepoMeta>(apiRoot, signal, fetchImpl, nowMs),
      readApi<CommitRow[]>(apiRoot + "/commits?per_page=8", signal, fetchImpl, nowMs),
      readApi<PullRow[]>(apiRoot + "/pulls?state=open&per_page=8", signal, fetchImpl, nowMs),
      readApi<IssueRow[]>(apiRoot + "/issues?state=open&per_page=8", signal, fetchImpl, nowMs),
    ]);
    if (!Array.isArray(commits) || !Array.isArray(pulls) || !Array.isArray(issues)) {
      throw new Error("GitHub returned an unexpected repository listing. No report was saved.");
    }
    // Every GitHub read answered: settle the breaker now so a later local
    // report/library failure cannot be recorded as an upstream outage.
    upstreamAnswered = true;
    circuits?.success(circuitKey);
    const fullName = safeText(metadata.full_name, 160) || label;
    const htmlRepo = safeGithubUrl(metadata.html_url, `/${owner}/${repo}`, `https://github.com/${owner}/${repo}`);
    const defaultBranch = safeText(metadata.default_branch, 120) || "unknown";
    const openIssues = issues.filter(issue => !issue.pull_request);
    const recentCommits = commits.slice(0, 8).map(row => {
      const sha = safeText(row.sha, 64);
      const message = safeText(row.commit?.message, 220).split(/\r?\n/)[0];
      const url = safeGithubUrl(row.html_url, `/${owner}/${repo}/commit/`, `${htmlRepo}/commit/${encodeURIComponent(sha)}`);
      return { sha: sha.slice(0, 12), message, date: safeDate(row.commit?.author?.date), url };
    });
    const openPulls = pulls.slice(0, 8).map(row => {
      const number = safeNumber(row.number) ?? 0;
      const url = safeGithubUrl(row.html_url, `/${owner}/${repo}/pull/`, `${htmlRepo}/pull/${number}`);
      return { number, title: safeText(row.title, 180), updatedAt: safeDate(row.updated_at), author: safeText(row.user?.login, 80), draft: row.draft === true, url };
    });
    const activeIssues = openIssues.slice(0, 8).map(row => {
      const number = safeNumber(row.number) ?? 0;
      const url = safeGithubUrl(row.html_url, `/${owner}/${repo}/issues/`, `${htmlRepo}/issues/${number}`);
      return { number, title: safeText(row.title, 180), updatedAt: safeDate(row.updated_at), author: safeText(row.user?.login, 80), url };
    });
    const stats = {
      fullName,
      description: safeText(metadata.description, 300),
      defaultBranch,
      stars: safeNumber(metadata.stargazers_count),
      forks: safeNumber(metadata.forks_count),
      openIssuesAndPullRequests: safeNumber(metadata.open_issues_count),
      archived: metadata.archived === true,
      pushedAt: safeDate(metadata.pushed_at),
      topics: Array.isArray(metadata.topics) ? metadata.topics.map(item => safeText(item, 40)).filter(Boolean).slice(0, 20) : [],
      recentCommits,
      openPulls,
      openIssues: activeIssues,
      checkedAt: at,
      reviewGate: "analysis-only; no files changed; awaiting explicit Execute",
    };
    const providerId = "github-public-api";
    const fingerprint = sha256(JSON.stringify([providerId, label]));
    const evidence: ResearchSource[] = [
      source("GitHub repository metadata — " + fullName, `${htmlRepo}`, question, JSON.stringify(stats, null, 2), at, providerId),
      ...recentCommits.map((item, _index) => source(
        "Recent commit " + item.sha,
        item.url,
        question,
        JSON.stringify({ message: item.message, date: item.date }),
        at, providerId,
      )),
      ...openPulls.map(item => source(
        "Open pull request #" + item.number,
        item.url, question,
        JSON.stringify(item), at, providerId,
      )),
      ...activeIssues.map(item => source(
        "Open issue #" + item.number,
        item.url, question,
        JSON.stringify(item), at, providerId,
      )),
    ];
    const citations: ResearchCitation[] = evidence.map(item => ({
      title: item.title, url: item.url, retrievedAt: at, query: question, excerpt: item.excerpt,
    }));
    const knownUrls = new Set(citations.map(item => item.url));
    const additionalSources = Array.isArray(input.analysisSources) ? input.analysisSources.slice(0, 32) : [];
    for (const raw of additionalSources) {
      if (typeof raw !== "string" || raw.length > 1000) continue;
      try {
        const url = new URL(raw);
        const repoPath = ("/" + owner + "/" + repo).toLowerCase();
        if (url.protocol !== "https:" || url.hostname !== "github.com" ||
            (url.pathname.toLowerCase() !== repoPath && !url.pathname.toLowerCase().startsWith(repoPath + "/")) ||
            url.search || url.hash || knownUrls.has(url.href)) continue;
        const urlPath = url.pathname.split("/").slice(3).join("/");
        const title = "Local OpenClaw reference — " + safeText(urlPath || fullName, 180);
        citations.push({
          title, url: url.href, retrievedAt: at, query: question,
          excerpt: "This GitHub reference URL was supplied by the local OpenClaw bridge. Its source body is not included in this hosted snapshot.",
        });
        evidence.push({
          title, url: url.href, query: question, status: "discovered", excerpt: "",
          fetchedAt: null, contentHash: null, at, providerId: "openclaw-local-reference",
          routeFingerprint: fingerprint,
        });
        knownUrls.add(url.href);
      } catch {
        // Malformed or non-GitHub references are omitted from the saved report.
      }
    }
    const summary = [
      `Read-only GitHub snapshot for ${fullName}.`,
      `Default branch: ${defaultBranch}. Stars: ${stats.stars ?? "not reported"}; forks: ${stats.forks ?? "not reported"}; open issues + pull requests reported by GitHub: ${stats.openIssuesAndPullRequests ?? "not reported"}.`,
      `This snapshot lists ${recentCommits.length} recent commits, ${openPulls.length} open pull requests, and ${activeIssues.length} open issues (each listing is capped at eight).`,
      stats.pushedAt ? `Last repository push recorded by GitHub: ${stats.pushedAt}.` : "",
      ...(analysis ? ["A local OpenClaw model supplied a separate synthesis. It is model-generated analysis, not independently verified fact."] : []),
      "No code was edited, merged, deployed, or executed. The saved report is a research backlog item and waits for the owner's explicit Execute instruction.",
    ].filter(Boolean).join("\n");
    const route: ResearchRoute = {
      provider: analysis ? "openclaw-local" : "github-public-api",
      configurationRevision: fingerprint,
      endpointOrigin: analysis ? "http://127.0.0.1:18789" : API,
      reportedModel: analysis ? (analysisModel || "OpenClaw local agent; exact model not reported") : null,
      requestId: analysisRequestId || null,
    };
    const steps = [
      { query: "repository metadata", ok: true, count: 1, status: "succeeded" as const, at, providerId, routeFingerprint: fingerprint },
      { query: "recent commits", ok: true, count: recentCommits.length, status: "succeeded" as const, at, providerId, routeFingerprint: fingerprint },
      { query: "open pull requests", ok: true, count: openPulls.length, status: "succeeded" as const, at, providerId, routeFingerprint: fingerprint },
      { query: "open issues", ok: true, count: activeIssues.length, status: "succeeded" as const, at, providerId, routeFingerprint: fingerprint },
    ];
    const result: ResearchResult = {
      ok: true,
      configured: true,
      citations,
      error: "",
      evidence,
      steps,
      route,
      providerIdentity: analysis
        ? { id: "openclaw-local", label: "OpenClaw local Gateway", strategy: "single_query", routeFingerprint: fingerprint, ...(analysisModel ? { model: analysisModel } : {}) }
        : { id: providerId, label: "GitHub public API", strategy: "multi_query", routeFingerprint: fingerprint },
      ...(analysis ? { providerAnswer: analysis } : {}),
      summary,
      report: buildEvidenceReport({ ok: true, configured: true, citations, error: "", evidence, steps, ...(analysis ? { providerAnswer: analysis } : {}) }, "deep", at),
      claims: [],
      partial: false,
    };
    const list = deps.list ?? listResearchReports;
    const save = deps.save ?? saveResearchReport;
    const existingPage = await list(accountOwnerId, { query: question, archived: false, limit: 10 });
    const existing = existingPage.items.find(item => item.question === question && !item.archived);
    try {
      const saved = await save(accountOwnerId, {
        question,
        result,
        tags: ["github-watch", "source-audit", "awaiting-execute", ...(analysis ? ["openclaw-analysis"] : [])],
        projectId: input.projectId ?? null,
        ...(existing ? { reportId: existing.reportId, expectedRevision: existing.revision } : {}),
      });
      result.persistence = { saved: true, ...saved };
    } catch {
      result.persistence = { saved: false, error: "GitHub was inspected, but the account Research Library could not save this snapshot. Export or retry it before leaving." };
    }
    circuits?.success(circuitKey);
    return { ok: true, owner, repo, report: result };
  } catch (error) {
    if (upstreamAnswered) {
      // The GitHub reads already succeeded; a local report/library failure is
      // not an outage and must not re-open the breaker for a live API.
      circuits?.success(circuitKey);
      return { ok: false, owner, repo, error: error instanceof Error ? error.message : "GitHub repository research failed." };
    }
    if (error instanceof RateLimitError) {
      // Honour GitHub's exact reset window when it is known so the breaker does
      // not re-probe while the API is still rate limited.
      circuits?.failure(circuitKey, { status: 429, retryAfterHeader: error.retryAt ?? null });
      return { ok: false, owner, repo, error: error.message, ...(error.retryAt ? { retryAt: error.retryAt } : {}) };
    }
    if (input.signal?.aborted) {
      // A caller-requested abort is not an upstream outage: release any half-open trial lease.
      circuits?.success(circuitKey);
    } else if (error instanceof UpstreamHttpError) {
      if (error.status === 429 || error.status >= 500 || error.status === 408) {
        circuits?.failure(circuitKey, { status: error.status, retryAfterHeader: error.status === 429 ? error.retryAfterHeader : (error.status >= 500 || error.status === 408 ? error.retryAfterHeader : null) });
      } else {
        // GitHub answered (e.g. 404 private/missing): the API is reachable,
        // so a half-open trial resolves rather than staying leased.
        circuits?.success(circuitKey);
      }
    } else {
      const status = httpStatusFromError(error);
      // An unexpected payload shape or unreadable JSON still came from a live API.
      if (status === null || status === 429 || status >= 500 || status === 408) circuits?.failure(circuitKey, { status });
      else circuits?.success(circuitKey);
    }
    return { ok: false, owner, repo, error: error instanceof Error ? error.message : "GitHub repository research failed." };
  }
}

function httpStatusFromError(error: unknown): number | null {
  if (error instanceof UpstreamHttpError) return error.status;
  const message = error instanceof Error ? error.message : "";
  const explicit = /\bHTTP (5\d\d)\b/.exec(message);
  if (explicit) return Number(explicit[1]);
  // A malformed/oversize 2xx payload or an unexpected listing shape came from a
  // live GitHub API: return a non-retryable status so the breaker resolves the
  // trial as success rather than recording an outage.
  if (/returned invalid JSON|larger than the research limit|unexpected repository listing/i.test(message)) return 422;
  return null;
}
