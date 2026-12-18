import { readBearerToken } from "../auth/bearer.ts";
import { sessionErrorStatus } from "../auth/session-resolution.ts";
import { requireUserId } from "../auth/verify.server.ts";
import { decideFetchSite } from "./request-guard.ts";
import { assertSameOrigin } from "./connectors/oauth-csrf.ts";
import { readJsonObjectBody } from "./request-body.ts";
import { readHaltState } from "./halt.server.ts";
import { consumeSharedMindRateLimit } from "./rate-limit.server.ts";
import { inspectGithubRepository } from "./github-repository-watch.server.ts";

const MAX_BODY = 180_000;

export async function handleGithubRepositoryWatch(request: Request): Promise<Response> {
  const json = (value: unknown, status = 200) => Response.json(value, {
    status,
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
  if (request.method !== "POST") return json({ ok: false, error: "Method not allowed." }, 405);
  if (decideFetchSite({ site: request.headers.get("sec-fetch-site"), mode: request.headers.get("sec-fetch-mode"), dest: request.headers.get("sec-fetch-dest"), method: request.method }) === "block") {
    return json({ ok: false, error: "Cross-site request blocked." }, 403);
  }
  const origin = assertSameOrigin(request);
  if (!origin.ok) return json({ ok: false, error: origin.error }, 403);
  let owner: string;
  try {
    owner = await requireUserId(readBearerToken(request));
  } catch (error) {
    const status = sessionErrorStatus(error);
    return json({ ok: false, error: status === 401 ? "Sign in is required. No repository was inspected." : "Session verification is unavailable. No repository was inspected." }, status);
  }
  if (request.headers.get("x-mind-expected-owner") !== owner) {
    return json({ ok: false, error: "The account changed or could not be confirmed. No repository was inspected." }, 403);
  }
  const stopped = await readHaltState(owner);
  if (stopped !== "off") return json({ ok: false, error: stopped === "on"
    ? "Emergency stop is on. No repository was inspected."
    : "Emergency-stop storage could not be checked. No repository was inspected." }, 423);
  const body = await readJsonObjectBody(request, MAX_BODY);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  const repository = typeof body.body.repository === "string" ? body.body.repository.trim() : "";
  const projectId = typeof body.body.projectId === "string" && body.body.projectId.trim()
    ? body.body.projectId.trim().slice(0, 100) : null;
  const analysis = body.body.analysis;
  if (analysis !== undefined && (typeof analysis !== "string" || !analysis.trim() || analysis.length > 40_000)) {
    return json({ ok: false, error: "The local research synthesis is empty or exceeds the save limit." }, 400);
  }
  const analysisModel = typeof body.body.analysisModel === "string" ? body.body.analysisModel.slice(0, 200) : undefined;
  const analysisRequestId = typeof body.body.analysisRequestId === "string" ? body.body.analysisRequestId.slice(0, 200) : undefined;
  if (body.body.analysisSources !== undefined && (!Array.isArray(body.body.analysisSources) || body.body.analysisSources.length > 32 ||
      body.body.analysisSources.some(value => typeof value !== "string" || value.length > 1000))) {
    return json({ ok: false, error: "Local source references must be a list of at most 32 URLs." }, 400);
  }
  const analysisSources = Array.isArray(body.body.analysisSources) ? body.body.analysisSources as string[] : undefined;
  const repoPart = repository.split("/")[1] ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(repository) || repoPart === "." || repoPart === "..") {
    return json({ ok: false, error: "Enter a public GitHub repository as owner/repository." }, 400);
  }
  const limit = await consumeSharedMindRateLimit("github-research-watch", owner, 4);
  if (!limit.ok) return json({ ok: false, error: "Repository research is rate limited or shared storage is unavailable. No request was sent.", retryAfterSec: limit.retryAfterSec }, 429);
  const { sharedIntegrationCircuits } = await import("./integration-resilience.ts");
  const circuitKey = "owner:" + owner + ":github:watch";
  const result = await inspectGithubRepository(
    { repository, accountOwnerId: owner, projectId, analysis, analysisModel, analysisRequestId, analysisSources, signal: request.signal },
    { circuits: sharedIntegrationCircuits, circuitKey },
  );
  return json(result, result.ok ? 200 : 502);
}
