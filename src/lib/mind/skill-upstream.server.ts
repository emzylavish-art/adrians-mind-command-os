import { createHash } from "node:crypto";
import { resolveAndPinMcpHostname, pinnedHttpFetch } from "./mcp/http-dns-pin.ts";
import type { SkillSourceWatch } from "./types.ts";
import { circuitFailureStatus, sharedIntegrationCircuits, type CircuitRegistry } from "./integration-resilience.ts";
import { readCappedBody } from "./mcp/http-body.ts";

export const SKILL_SOURCE_CIRCUIT_KEY = "github:skill-source";

const API_ORIGIN = "https://api.github.com";
const MAX_SOURCE_BYTES = 20_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const REPO_PART = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;

type GithubReply = { status: number; ok: boolean; text: () => Promise<string>; headers?: { get(name: string): string | null }; body?: unknown };
type Request = (url: URL, signal: AbortSignal) => Promise<GithubReply>;
export type PublicSkillSourceRequest = { repository: string; path: string; knownCommit?: string | null };
export type PublicSkillSourceResult =
  | { ok: true; unchanged: true; repository: string; path: string; commitSha: string; license: string; sourceUrl: string }
  | { ok: true; unchanged: false; repository: string; path: string; commitSha: string; blobSha: string; license: string; sourceUrl: string; contentHash: string; title: string; summary: string; markdown: string }
  | { ok: false; error: string };
export type PublicSkillSourceDependencies = { request?: Request; lookup?: (hostname: string) => Promise<string[]>; token?: string | null; circuits?: CircuitRegistry | null };

function validRepository(value: string): { owner: string; repo: string } | null {
  const parts = value.trim().split("/");
  if (parts.length !== 2 || !REPO_PART.test(parts[0]) || !REPO_PART.test(parts[1])) return null;
  return { owner: parts[0], repo: parts[1] };
}
function validSkillPath(value: string): boolean {
  if (typeof value !== "string" || value.length > 180 || !/^[A-Za-z0-9._/-]+$/.test(value)) return false;
  const parts = value.split("/");
  return parts.every(part => part && part !== "." && part !== "..") &&
    (parts.at(-1) === "SKILL.md" || parts.at(-1) === "skill.md");
}
function apiUrl(path: string): URL {
  const url = new URL(path, API_ORIGIN);
  if (url.origin !== API_ORIGIN) throw new Error("Invalid GitHub API destination.");
  return url;
}
async function defaultRequest(url: URL, signal: AbortSignal, lookup = resolveAndPinMcpHostname, token?: string | null): Promise<GithubReply> {
  const pinned = await lookup(url.hostname);
  if (!pinned.ok) throw new Error("GitHub's API hostname could not be safely resolved.");
  return pinnedHttpFetch(url, pinned.pinnedAddress, url.hostname, {
    method: "GET",
    headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "Adrians-MindOS-Skill-Source", ...(token ? { authorization: "Bearer " + token } : {}) },
    signal,
    streamResponse: "all",
  });
}
/** Marks a failure the endpoint itself answered: not an outage, so a half-open trial is released. */
function answeredError(message: string): Error {
  return Object.assign(new Error(message), { answered: true });
}
type ClassifiedError = Error & { status?: number; retryAfterHeader?: string | null; answered?: boolean; outage?: boolean };
async function readJson(request: Request, path: string, signal: AbortSignal): Promise<unknown> {
  let response: GithubReply;
  try {
    response = await request(apiUrl(path), signal);
  } catch (error) {
    // No HTTP status line arrived: a DNS-pin refusal, socket reset, TLS error or
    // the 20 s budget expiring is a transport outage, never a shape defect.
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), { outage: true }) as ClassifiedError;
  }
  let raw = "";
  try {
    const capped = await readCappedBody({
      headers: response.headers ?? { get: () => null },
      body: response.body,
      text: () => response.text(),
    }, MAX_RESPONSE_BYTES, { signal });
    if (!capped.ok) throw answeredError("GitHub returned a response that exceeded the size limit.");
    raw = capped.text;
  } catch (error) {
    // The status line arrived: settle on it. The provider's own timeout budget
    // expiring mid-body is an upstream timeout, not an answered malformed reply.
    const timedOut = signal.aborted && signal.reason instanceof Error && signal.reason.name === "TimeoutError";
    if (timedOut) {
      const timeout = new Error("GitHub skill source read timed out.") as ClassifiedError;
      timeout.outage = true;
      throw timeout;
    }
    if (error instanceof Error && (error as ClassifiedError).answered) throw error;
    throw answeredError("GitHub could not verify this skill source (HTTP " + response.status + ").");
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_RESPONSE_BYTES) throw answeredError("GitHub returned a response that exceeded the size limit.");
  if (response.status === 403 || response.status === 429) {
    const failure = new Error("GitHub rate limit or access policy blocked this source check. Try again later.") as ClassifiedError;
    failure.status = response.status;
    failure.outage = true;
    failure.retryAfterHeader = response.status === 429
      ? (response.headers?.get?.("retry-after") ?? response.headers?.get?.("x-ratelimit-reset") ?? null)
      : null;
    throw failure;
  }
  if (response.status === 404) throw new Error("The public GitHub repository, file or commit was not found.");
  if (!response.ok) {
    const failure = new Error("GitHub could not verify this skill source (HTTP " + response.status + ").") as ClassifiedError;
    failure.status = response.status;
    throw failure;
  }
  try { return JSON.parse(raw) as unknown; }
  catch { throw answeredError("GitHub returned invalid source metadata."); }
}
function parseSkillMarkdown(raw: string): { title: string; summary: string } | null {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]{1,3000}?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) return null;
  const frontmatter = match[1];
  const name = /^name:\s*([a-z0-9][a-z0-9-]{0,63})\s*$/mi.exec(frontmatter)?.[1];
  const description = /^description:\s*["']?([^\r\n"'\p{Cc}]{1,240})["']?\s*$/miu.exec(frontmatter)?.[1]?.trim();
  if (!name || !NAME.test(name) || !description || !match[2].trim()) return null;
  return { title: name, summary: description };
}
export async function inspectPublicGitHubSkillSource(input: PublicSkillSourceRequest, dependencies: PublicSkillSourceDependencies = {}): Promise<PublicSkillSourceResult> {
  const repository = validRepository(input.repository);
  if (!repository) return { ok: false, error: "Enter a public GitHub repository as owner/repository." };
  if (!validSkillPath(input.path)) return { ok: false, error: "The skill path must end in SKILL.md and cannot contain traversal segments." };
  const knownCommit = input.knownCommit?.trim() ?? "";
  if (knownCommit && !/^[a-f0-9]{40}$/i.test(knownCommit)) return { ok: false, error: "The saved source commit is invalid; nothing was acknowledged." };
  const signal = AbortSignal.timeout(20_000);
  // Injected request without a registry (tests) stays exempt; production uses the shared breaker.
  const circuits = dependencies.circuits === undefined
    ? (dependencies.request ? null : sharedIntegrationCircuits)
    : dependencies.circuits;
  const admitted = circuits ? circuits.admit(SKILL_SOURCE_CIRCUIT_KEY) : null;
  if (admitted && !admitted.allowed) {
    return { ok: false, error: "GitHub skill source checks are paused after repeated upstream failures. Nothing was read. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + "." };
  }
  const request: Request = dependencies.request ?? ((url, abort) => defaultRequest(url, abort, hostname =>
    resolveAndPinMcpHostname(hostname, dependencies.lookup), dependencies.token ?? process.env.GITHUB_SKILL_SOURCE_TOKEN));
  const { owner, repo } = repository;
  const name = owner + "/" + repo;
  const root = "repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo);
  let recordedFailure = false;
  try {
    const metadataValue = await readJson(request, root, signal);
    if (!metadataValue || typeof metadataValue !== "object" || Array.isArray(metadataValue)) {
      return { ok: false, error: "GitHub returned unexpected repository metadata." };
    }
    const metadata = metadataValue as Record<string, unknown>;
    if (metadata.full_name !== name || metadata.archived === true || metadata.disabled === true || metadata.private === true) {
      return { ok: false, error: "Only an active public GitHub repository can be used as a skill source." };
    }
    const licence = metadata.license && typeof metadata.license === "object" ? metadata.license as Record<string, unknown> : {};
    const license = typeof licence.spdx_id === "string" ? licence.spdx_id : "";
    if (!license || license === "NOASSERTION" || license === "NONE" || !/^[A-Za-z0-9.+-]{1,80}$/.test(license)) {
      return { ok: false, error: "GitHub has no verifiable SPDX license for this repository. The skill was not imported." };
    }
    const commitRows = await readJson(request, root + "/commits?path=" + encodeURIComponent(input.path) + "&per_page=1", signal);
    if (!Array.isArray(commitRows)) return { ok: false, error: "GitHub did not return a latest commit for this skill path." };
    const latest = commitRows[0] && typeof commitRows[0] === "object" ? (commitRows[0] as Record<string, unknown>) : {};
    const commitSha = typeof latest.sha === "string" && /^[a-f0-9]{40}$/i.test(latest.sha) ? latest.sha : "";
    if (!commitSha) return { ok: false, error: "The latest skill source commit could not be verified." };
    const sourceUrl = "https://github.com/" + owner + "/" + repo + "/blob/" + commitSha + "/" + input.path.split("/").map(encodeURIComponent).join("/");
    if (knownCommit && knownCommit.toLowerCase() === commitSha.toLowerCase()) {
      circuits?.success(SKILL_SOURCE_CIRCUIT_KEY);
      return { ok: true, unchanged: true, repository: name, path: input.path, commitSha, license, sourceUrl };
    }
    const fileValue = await readJson(request, root + "/contents/" + input.path.split("/").map(encodeURIComponent).join("/") + "?ref=" + commitSha, signal);
    if (!fileValue || typeof fileValue !== "object" || Array.isArray(fileValue)) {
      return { ok: false, error: "GitHub returned unexpected file metadata." };
    }
    const file = fileValue as Record<string, unknown>;
    if (file.type !== "file" || file.path !== input.path || file.encoding !== "base64" || typeof file.content !== "string" || file.content.length > Math.ceil(MAX_SOURCE_BYTES * 4 / 3) + 16) {
      return { ok: false, error: "The selected GitHub path is not a bounded regular SKILL.md file." };
    }
    const compact = file.content.replace(/\s/g, "");
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compact)) {
      return { ok: false, error: "GitHub returned invalid base64 skill content." };
    }
    const bytes = Buffer.from(compact, "base64");
    if (bytes.length > MAX_SOURCE_BYTES || bytes.toString("base64") !== compact) return { ok: false, error: "The selected skill exceeds the 20 KB limit or is not valid base64." };
    const markdown = bytes.toString("utf8");
    if (Buffer.from(markdown, "utf8").compare(bytes) !== 0) return { ok: false, error: "The skill source is not valid UTF-8 text." };
    if (/private key|BEGIN [A-Z ]*PRIVATE|sk-live|xai-|api[_-]?key\s*[:=]/i.test(markdown)) return { ok: false, error: "The source appears to contain credentials. It was not imported." };
    const details = parseSkillMarkdown(markdown);
    if (!details) return { ok: false, error: "The file is not a valid Agent Skill with name and description frontmatter." };
    circuits?.success(SKILL_SOURCE_CIRCUIT_KEY);
    return {
      ok: true, unchanged: false, repository: name, path: input.path, commitSha,
      blobSha: typeof file.sha === "string" && /^[a-f0-9]{40}$/i.test(file.sha) ? file.sha : "",
      license, sourceUrl, contentHash: createHash("sha256").update(bytes).digest("hex"),
      title: details.title, summary: details.summary, markdown,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The GitHub skill source check failed.";
    const failureStatus = error instanceof Error && "status" in error ? (error as ClassifiedError).status ?? null : null;
    const retryAfterHeader = error instanceof Error && "retryAfterHeader" in error ? (error as ClassifiedError).retryAfterHeader ?? null : null;
    const answered = error instanceof Error && (error as ClassifiedError).answered === true;
    const transport = error instanceof Error && (error as ClassifiedError).outage === true;
    // Explicit classification: an answered shape defect releases the trial; a
    // transport throw or a 408/429/5xx (plus GitHub's 403 rate limit) is an
    // outage; any unclassified legacy error keeps the original wording check.
    const isOutage = transport || (failureStatus !== null
      ? (failureStatus === 403 || circuitFailureStatus(failureStatus))
      : /rate limit|HTTP 5\d\d|HTTP 429|size limit|unexpected|invalid|did not return|could not be safely resolved/i.test(message));
    if (circuits && !answered && isOutage) {
      recordedFailure = true;
      circuits.failure(SKILL_SOURCE_CIRCUIT_KEY, { status: failureStatus, retryAfterHeader });
    }
    return { ok: false, error: message };
  } finally {
    // A rejected skill (licence missing, path invalid, credential scan) or a
    // non-retryable 404/400 still means GitHub answered. Release any half-open
    // trial lease unless this attempt actually recorded an outage failure.
    if (circuits && !recordedFailure) circuits.success(SKILL_SOURCE_CIRCUIT_KEY);
  }
}

const SKILL_SOURCE_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function skillSourceDue(watch: SkillSourceWatch, now: string): boolean {
  if (!watch.autoCheck) return false;
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) return false;
  const last = watch.lastCheckedAt ? Date.parse(watch.lastCheckedAt) : Number.NaN;
  return !Number.isFinite(last) || nowMs - last >= SKILL_SOURCE_REFRESH_INTERVAL_MS;
}

/** Checks a bounded set of opted-in sources and records metadata only, never source code. */
export async function refreshSkillSourceWatches(
  watches: readonly SkillSourceWatch[],
  now: string,
  limit = 1,
  dependencies: PublicSkillSourceDependencies = {},
): Promise<{ watches: SkillSourceWatch[]; checked: number }> {
  const selected = watches
    .filter(watch => skillSourceDue(watch, now))
    .sort((a, b) => (a.lastCheckedAt ?? "").localeCompare(b.lastCheckedAt ?? ""))
    .slice(0, Math.max(0, Math.min(100, Math.trunc(limit))));
  if (!selected.length) return { watches: [...watches], checked: 0 };
  const results = await Promise.all(selected.map(async watch => {
    const checkedAt = new Date(now).toISOString();
    const result = await inspectPublicGitHubSkillSource({
      repository: watch.repository,
      path: watch.path,
      knownCommit: watch.latestCommit ?? watch.importedCommit ?? null,
    }, dependencies);
    if (!result.ok) return {
      ...watch, lastCheckedAt: checkedAt, status: "error" as const, lastError: result.error.slice(0, 400),
    };
    if (result.unchanged) {
      const pending = !!watch.latestCommit && watch.latestCommit !== watch.importedCommit;
      return {
        ...watch, latestCommit: result.commitSha, latestLicense: result.license, latestSourceUrl: result.sourceUrl,
        lastCheckedAt: checkedAt, status: pending ? "update_available" as const : "up_to_date" as const, pendingMarkdown: pending ? watch.pendingMarkdown : null, lastError: "",
      };
    }
    return {
      ...watch, latestCommit: result.commitSha, latestLicense: result.license, latestSourceUrl: result.sourceUrl,
      latestContentHash: result.contentHash, pendingMarkdown: result.markdown ?? null, latestTitle: result.title, latestSummary: result.summary,
      lastCheckedAt: checkedAt, status: "update_available" as const, lastError: "",
    };
  }));
  const byId = new Map(results.map(watch => [watch.id, watch]));
  return { watches: watches.map(watch => byId.get(watch.id) ?? watch), checked: selected.length };
}
