import { readBearerToken } from "../../auth/bearer.ts";
import { sessionErrorStatus, SessionResolutionError } from "../../auth/session-resolution.ts";
import { readJsonObjectBody } from "../request-body.ts";
import { runHostedFileOperation } from "./hosted-files.server.ts";
import { managedBuildBinding, isManagedBuildAgent, managedBuildReady, managedBuildCwd } from "./managed-build-authority.ts";
import { accountProjectAvailable, validAccountProject } from "./account-workspace.ts";
import { getSql } from "../../db.ts";
import { requireUserId } from "../../auth/verify.server";
import { assertSameOrigin } from "../connectors/oauth-csrf";
import { haltIsOn } from "../halt.server";
import { recordPermissionCenterEvent } from "../permission-center.server.ts";
import { enqueueJob, listJobEvents, onlineAgents, readJob } from "../pc-pairing/coordination.server.ts";

const MAX_CWD = 500;
const MAX_PATH = 1_000;
const MAX_CONTENT = 1_000_000;
const OPERATIONS = new Set(["list", "read", "write", "search", "rename", "delete"]);
function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

async function ownerIdFromRequest(request: Request): Promise<string> {
  return requireUserId(readBearerToken(request));
}

export async function handleKimiFiles(request: Request): Promise<Response> {
  let ownerId: string;
  try {
    ownerId = await ownerIdFromRequest(request);
  } catch (error) {
    const status = sessionErrorStatus(error);
    return json({ ok: false, error: status === 401 ? "Sign in is required." : "Build files could not verify your session." }, status);
  }
  try {
    if (request.method === "POST") {
      const origin = assertSameOrigin(request);
      if (!origin.ok) return json({ ok: false, error: origin.error }, 403);
      if (await haltIsOn(ownerId)) {
        await recordPermissionCenterEvent(ownerId, { requester: "build-files", action: "file_write", target: "halted-request", kind: "refused", actor: "system", status: "denied", emergencyStopOn: true, detail: "Emergency stop is on. No file operation was queued." });
        return json({ ok: false, error: "Emergency stop is on. No file operation was queued." }, 403);
      }
      const parsed = await readJsonObjectBody(request, 1_572_864);
      if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
      const body = parsed.body as { operation?: unknown; cwd?: unknown; path?: unknown; content?: unknown; to?: unknown; query?: unknown; confirm?: unknown; expectedContent?: unknown; expectedMissing?: unknown; expectedRevision?: unknown; workspace?: unknown; action?: unknown; expectedSnapshot?: unknown; cursor?: unknown; directory?: unknown; projectId?: unknown; expectedOwnerId?: unknown };
      if (body.expectedOwnerId !== undefined && body.expectedOwnerId !== ownerId) return json({ ok: false, error: "The account changed. Open the file again." }, 409);
      const requested = body.projectId != null && body.workspace === undefined && !body.cwd ? "hosted" : body.workspace;
      const binding = managedBuildBinding();
      const agents = (await onlineAgents(ownerId)).filter(agent => agent.id !== binding?.id || (requested === agent.id && isManagedBuildAgent(ownerId, agent.id)));
      if (requested !== undefined && (typeof requested !== "string" || !requested)) return json({ ok: false, error: "Invalid workspace." }, 400);
      if (requested === undefined && agents.length > 1) return json({ ok: false, error: "Choose the computer that owns this workspace. No alternate was selected." }, 409);
      const agent = requested === undefined ? agents[0] : agents.find((item) => item.id === requested);
      if (requested !== undefined && requested !== "hosted" && !agent) {
        return json({ ok: false, error: "The PC that owns this file is offline. Reconnect it to continue." }, 409);
      }
      if (!agent) {
        if (body.cwd && requested !== "hosted") return json({ ok: false, error: "Reconnect the PC that owns this workspace path." }, 409);
        const response = await runHostedFileOperation(body, ownerId);
        response.headers.set("X-Mind-Workspace", "hosted");
        const op = typeof body.operation === "string" ? body.operation : "";
        if (op === "read" || op === "write" || op === "delete") {
          const permAction = op === "read" ? "file_read" : op === "write" ? "file_write" : "file_delete";
          const target = typeof body.path === "string" ? body.path : "";
          await recordPermissionCenterEvent(ownerId, {
            requester: "build-files",
            action: permAction,
            target,
            kind: response.ok ? "executed" : "refused",
            actor: response.ok ? "owner" : "system",
            status: response.ok ? "approved" : "denied",
            emergencyStopOn: false,
            detail: response.ok ? `Hosted ${permAction} executed for ${target}.` : `Hosted ${permAction} refused or failed (HTTP ${response.status}).`,
          });
        }
        return response;
      }
      if (body.projectId != null && ownerId !== "dev-user") {
        if (!validAccountProject(body.projectId)) return json({ ok: false, error: "Invalid Work project." }, 400);
        if (!await accountProjectAvailable(await getSql(), ownerId, body.projectId)) return json({ ok: false, error: "This Work project is unavailable for the current account." }, 404);
      }
      const managed = isManagedBuildAgent(ownerId, agent.id);
      if (managed && (!managedBuildReady(agent) || !validAccountProject(body.projectId) || body.cwd !== managedBuildCwd(body.projectId))) return json({ ok: false, error: "Choose the available isolated worker and its named project first." }, 409);
      const operation = typeof body.operation === "string" ? body.operation : "";
      if (!OPERATIONS.has(operation)) return json({ ok: false, error: "Unsupported file operation." }, 400);
      const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim().slice(0, MAX_CWD) : undefined;
      const path = typeof body.path === "string" ? body.path.slice(0, MAX_PATH) : undefined;
      const content = typeof body.content === "string" ? body.content : undefined;
      const to = typeof body.to === "string" ? body.to.slice(0, MAX_PATH) : undefined;
      const query = typeof body.query === "string" ? body.query.slice(0, 200) : undefined;
      if ((operation === "read" || operation === "write" || operation === "rename" || operation === "delete") && !path) return json({ ok: false, error: "path is required." }, 400);
      if (operation === "rename" && !to) return json({ ok: false, error: "to is required." }, 400);
      if (operation === "search" && !query) return json({ ok: false, error: "query is required." }, 400);
      if ((operation === "rename" || operation === "delete") && body.confirm !== true) return json({ ok: false, error: "Explicit confirmation is required. Nothing changed." }, 400);
      if (operation === "write" && (content === undefined || content.length > MAX_CONTENT)) return json({ ok: false, error: "content is required and must be at most 1 MB." }, 400);

      if ((body.expectedContent !== undefined || body.expectedMissing === true || body.expectedRevision !== undefined) && !managed && agent.fileProtocol !== 2) {
        return json({ ok: false, error: "Update the paired companion before changing a reviewed file." }, 409);
      }
      if ((operation === "rename" || operation === "delete") && typeof body.expectedRevision !== "string") {
        return json({ ok: false, error: "Read the file again before confirming this change." }, 409);
      }
      if (operation === "write" && body.expectedMissing !== true && typeof body.expectedContent !== "string" && typeof body.expectedRevision !== "string") return json({ ok: false, error: "Read the file before saving, or explicitly create a missing file." }, 409);
      const job = await enqueueJob({ ownerId, agentId: agent.id, kind: "file-op", command: `file:${operation}`, confirm: false, payload: { operation, cwd, path, content, to, query, expectedContent: body.expectedContent, expectedRevision: body.expectedRevision, expectedMissing: body.expectedMissing === true, confirm: body.confirm === true, ...(managed ? { runtimeKind: "managed-hosted", projectId: body.projectId } : {}) } });
      return json({ ok: true, jobId: job.id, workspace: agent.id, status: job.status, operation }, 202);
    }
    if (request.method === "GET") {
      const jobId = new URL(request.url).searchParams.get("jobId") || "";
      const job = await readJob(jobId);
      if (!job || job.ownerId !== ownerId || job.kind !== "file-op") return json({ ok: false, error: "File operation not found." }, 404);
      return json({ ok: true, job: { id: job.id, status: job.status, output: job.output || "", error: job.error || "", createdAt: job.createdAt, updatedAt: job.updatedAt }, events: await listJobEvents(ownerId, job.id) });
    }
    return json({ ok: false, error: "Method not allowed." }, 405);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unauthorized";
    const status = message === "Unauthorized" ? 401 : error instanceof SessionResolutionError ? error.status : 403;
    return json({ ok: false, error: message === "Unauthorized" ? "Sign in is required." : message }, status);
  }
}
