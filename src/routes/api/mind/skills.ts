import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { getSql } from "@/lib/db";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { readJsonObjectBody } from "@/lib/mind/request-body";
import { allowSharedMindRequest } from "@/lib/mind/rate-limit.server";
import { inspectPublicGitHubSkillSource } from "@/lib/mind/skill-upstream.server";

import { listInstructionMetadata, readInstructionPreferences, saveInstructionPreferences, instructionHistory } from "@/lib/mind/skill-instructions.server";
import { readSkillForgeCatalog, saveSkillForgeCatalog, readSkillForgeGrantedScopes, setSkillForgeScope, listSkillForgeEvents, skillForgeHarvestStatus, requestSkillForgeApproval, decideSkillForgeApproval, listPendingSkillForgeApprovals, consumeSkillForgeApproval, beginSkillForgeExecution, recordSkillForgeEvent } from "@/lib/mind/skill-forge.server";
import { invokeSkillThroughBroker } from "@/lib/mind/skills/broker";
import { callRegistryTool, listRegistryTools } from "@/lib/mind/mcp/registry";
import { haltIsOn } from "@/lib/mind/halt.server";
import { managedBrowserConfig, managedBrowserRequest } from "@/lib/mind/managed-browser.server";
import { readOwnerHyperbrowserApiKey } from "@/lib/mind/hyperbrowser-cloud.server";
import { browserInput } from "@/lib/mind/managed-browser";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

function slug(title: string) {
  const clean = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
  return clean || "from-chat";
}

const INTERNAL_ERROR_RE = /(select\s+|insert\s+|update\s+|delete\s+|postgres|pglite|relation\s+"?|column\s+"?|syntax error|enoent|eacces|epipe|econn|\bat\s+\S+:\d+|\/home\/|\/var\/|\/tmp\/|stack|secret|token|bearer|api[_-]?key)/i;

function safeSkillError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const msg = error.message.trim();
  if (!msg || msg.length > 160 || INTERNAL_ERROR_RE.test(msg)) return fallback;
  return msg;
}


export const Route = createFileRoute("/api/mind/skills")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let owner: string;
        try { owner = await requireUserId(readBearerToken(request)); }
        catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Skills could not verify your session." }, status);
        }
        try {
          if (new URL(request.url).searchParams.get("view") === "forge") {
            const sql = await getSql();
            const [{ revision, catalog }, harvest, events, pendingApprovals, grants] = await Promise.all([
              readSkillForgeCatalog(owner, sql), skillForgeHarvestStatus(sql), listSkillForgeEvents(owner, null, sql),
              listPendingSkillForgeApprovals(owner, sql), sql.query<{ skill_id: string; permission_scope: string }>("select skill_id,permission_scope from mind_skill_forge_grants where owner_id=$1 and revoked_at is null", [owner]),
            ]);
            const grantedScopes: Record<string, string[]> = {};
            for (const row of grants) (grantedScopes[row.skill_id] ??= []).push(row.permission_scope);
            return json({ ok: true, revision, catalog, harvest, events, pendingApprovals, grantedScopes });
          }
          const catalog = await listInstructionMetadata();
          return json({ ok: true, skills: catalog.map((entry) => entry.id), catalog, ...await readInstructionPreferences(owner), history: await instructionHistory(owner) });
        } catch { return json({ ok: false, error: "Skill catalog or assignment storage could not be read. No instructions were enabled." }, 503); }
      },
      PUT: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return json({ ok: false, error: origin.error }, 403);
        let owner: string;
        try { owner = await requireUserId(readBearerToken(request)); }
        catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Skills could not verify your session." }, status);
        }
        const body = await readJsonObjectBody(request, 1_000_000);
        if (!body.ok) return json({ ok: false, error: body.error }, body.status);
        try {
          if (body.body.action === "save_forge_catalog") {
            const saved = await saveSkillForgeCatalog(owner, body.body.catalog, body.body.expectedRevision as number, await getSql());
            return json({ ok: true, ...saved });
          }
          return json({ ok: true, ...await saveInstructionPreferences(owner, body.body.preferences, body.body.expectedRevision as number, await listInstructionMetadata()) });
        } catch (error) { return json({ ok: false, error: safeSkillError(error, "Skill preferences could not be saved.") }, 409); }
      },
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return json({ ok: false, error: origin.error }, 403);
        let owner: string;
        try { owner = await requireUserId(readBearerToken(request)); }
        catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Skills could not verify your session." }, status);
        }
        const result = await readJsonObjectBody(request, 64_000);
        if (!result.ok) return json({ ok: false, error: result.error }, result.status);
        if (result.body.action === "bind_forge_mcp") {
          if (typeof result.body.skillId !== "string" || typeof result.body.serverId !== "string" || typeof result.body.toolName !== "string") return json({ ok: false, error: "skillId, serverId, and toolName are required." }, 400);
          const sql = await getSql();
          const current = await readSkillForgeCatalog(owner, sql);
          const skill = current.catalog.skills.find((entry) => entry.id === result.body.skillId);
          if (!skill || skill.reviewStatus !== "accepted" || skill.endpoint.kind === "native") return json({ ok: false, error: "Review this skill first; native adapters cannot be replaced." }, 409);
          const serverId = result.body.serverId.trim().slice(0, 100);
          const toolName = result.body.toolName.trim().slice(0, 100);
          const registered = await listRegistryTools(owner, globalThis.fetch, { registryDb: sql, isHalted: haltIsOn });
          const match = registered.find((tool) => tool.serverId === serverId && tool.name === toolName && tool.enabled && tool.status !== "error" && tool.status !== "disabled");
          if (!match) return json({ ok: false, error: "That exact enabled MCP tool is not present in this owner's current registry. Nothing was bound." }, 409);
          const catalog = { ...current.catalog, skills: current.catalog.skills.map((entry) => entry.id === skill.id ? { ...entry, endpoint: { kind: "mcp" as const, serverId, toolName } } : entry) };
          try {
            const saved = await saveSkillForgeCatalog(owner, catalog, current.revision, sql, new Date().toISOString(), new Set([skill.id]));
            return json({ ok: true, ...saved });
          } catch (error) { return json({ ok: false, error: safeSkillError(error, "MCP binding was not saved.") }, 409); }
        }
        if (result.body.action === "set_forge_scope") {
          try {
            if (typeof result.body.skillId !== "string" || typeof result.body.scope !== "string" || typeof result.body.granted !== "boolean") return json({ ok: false, error: "skillId, scope, and granted are required." }, 400);
            await setSkillForgeScope(owner, result.body.skillId, result.body.scope, result.body.granted, await getSql());
            return json({ ok: true, granted: result.body.granted });
          } catch (error) { return json({ ok: false, error: safeSkillError(error, "Permission scope was not changed.") }, 409); }
        }
        if (result.body.action === "request_forge_approval") {
          if (!await allowSharedMindRequest("skill_forge_approval", owner, 30, 10 * 60_000)) return json({ ok: false, error: "Too many skill approval requests. Try again later." }, 429);
          if (typeof result.body.skillId !== "string" || !result.body.args || typeof result.body.args !== "object" || Array.isArray(result.body.args)) return json({ ok: false, error: "skillId and an args object are required." }, 400);
          try { return json({ ok: true, ...await requestSkillForgeApproval(owner, result.body.skillId, result.body.args as Record<string, unknown>, await getSql()) }); }
          catch (error) { return json({ ok: false, error: safeSkillError(error, "Approval was not created.") }, 409); }
        }
        if (result.body.action === "decide_forge_approval") {
          if (typeof result.body.approvalId !== "string" || typeof result.body.approved !== "boolean") return json({ ok: false, error: "approvalId and an owner decision are required." }, 400);
          try { return json({ ok: true, ...await decideSkillForgeApproval(owner, result.body.approvalId, result.body.approved, await getSql()) }); }
          catch (error) { return json({ ok: false, error: safeSkillError(error, "Approval decision was not saved.") }, 409); }
        }
        if (result.body.action === "invoke_forge_skill") {
          if (!await allowSharedMindRequest("skill_forge_invoke", owner, 30, 60_000)) return json({ ok: false, error: "Too many Skill Forge calls. Try again shortly." }, 429);
          if (typeof result.body.skillId !== "string" || !result.body.args || typeof result.body.args !== "object" || Array.isArray(result.body.args)) return json({ ok: false, error: "skillId and an args object are required." }, 400);
          const sql = await getSql();
          let browserOptions: ReturnType<typeof managedBrowserConfig> | null = null;
          const browserConfig = async () => {
            if (!browserOptions) {
              const apiKey = await readOwnerHyperbrowserApiKey(owner, { sql });
              browserOptions = managedBrowserConfig(process.env, { sql, owner, apiKey });
            }
            return browserOptions;
          };
          const invoked = await invokeSkillThroughBroker({ ownerId: owner, skillId: result.body.skillId, args: result.body.args as Record<string, unknown>, ...(typeof result.body.approvalId === "string" ? { approvalId: result.body.approvalId } : {}) }, {
            loadSkill: async (ownerId, skillId) => (await readSkillForgeCatalog(ownerId, sql)).catalog.skills.find((skill) => skill.id === skillId) ?? null,
            grantedScopes: (ownerId, skillId) => readSkillForgeGrantedScopes(ownerId, skillId, sql),
            isHalted: haltIsOn,
            hasApproval: (approval) => consumeSkillForgeApproval(approval, sql),
            beginExecution: ({ event, approval }) => beginSkillForgeExecution({ ownerId: owner, event, ...(approval ? { approval } : {}) }, sql),
            workerAvailable: async (skill) => {
              const endpoint = skill.endpoint;
              if (endpoint.kind === "native" && endpoint.adapterId === "managed-browser") return Boolean((await browserConfig()).worker && sql.transaction);
              if (endpoint.kind !== "mcp" || !endpoint.serverId || !endpoint.toolName) return false;
              const tools = await listRegistryTools(owner, globalThis.fetch, { registryDb: sql, isHalted: haltIsOn });
              return tools.some((tool) => tool.serverId === endpoint.serverId && tool.name === endpoint.toolName && tool.enabled && tool.status !== "error" && tool.status !== "disabled");
            },
            execute: async ({ ownerId, skill, args }) => {
              if (skill.endpoint.kind === "native" && skill.endpoint.adapterId === "managed-browser") {
                if (typeof args.action !== "string" || !browserInput(args)) return { ok: false, text: "This managed browser adapter supports only its registered session actions. Typing, credential entry, and unsupported actions were not attempted." };
                if ("approved" in args || "owner" in args) return { ok: false, text: "Client-supplied approval or owner claims are ignored. Nothing ran." };
                const body = { ...args, owner: ownerId, ...(args.action === "start" ? { approved: true } : {}) };
                const reply = await managedBrowserRequest(sql, ownerId, body, await browserConfig());
                const data = reply.body as Record<string, unknown>;
                const session = data.session && typeof data.session === "object" ? data.session as Record<string, unknown> : {};
                const frame = data.frame && typeof data.frame === "object" ? data.frame as Record<string, unknown> : {};
                const errorText = typeof data.error === "string" ? data.error : "";
                return {
                  ok: reply.status >= 200 && reply.status < 300 && !errorText,
                  text: errorText || `Managed browser returned HTTP ${reply.status}.`,
                  evidence: { action: args.action, httpStatus: reply.status, ...(typeof session.phase === "string" ? { phase: session.phase } : {}), screenshotCaptured: typeof frame.image === "string" },
                  data: data,
                };
              }
              if (skill.endpoint.kind !== "mcp" || !skill.endpoint.serverId || !skill.endpoint.toolName) return { ok: false, text: "No executable adapter is configured. Nothing ran." };
              const mcp = await callRegistryTool({ userId: ownerId, serverId: skill.endpoint.serverId, tool: skill.endpoint.toolName, args, getSql, registryDb: sql, isHalted: haltIsOn });
              return { ok: mcp.ok, text: mcp.text, evidence: { adapter: "mcp", status: mcp.status, ...(mcp.code ? { code: mcp.code } : {}) }, data: mcp.data };
            },
            emitEvent: async (event) => { await recordSkillForgeEvent({ ownerId: owner, taskId: event.taskId, skillId: event.skillId, source: event.source, status: event.status, detail: event.detail, eventId: event.eventId, at: event.at }, sql); },
          });
          return json(invoked, invoked.status === "denied" ? 403 : invoked.status === "unavailable" ? 503 : 200);
        }
        if (result.body.action === "check_upstream") {
          if (!await allowSharedMindRequest("skill_upstream", owner, 20, 10 * 60_000)) {
            return json({ ok: false, error: "Too many upstream skill checks. Try again later." }, 429);
          }
          const repository = typeof result.body.repository === "string" ? result.body.repository : "";
          const path = typeof result.body.path === "string" ? result.body.path : "";
          const knownCommit = typeof result.body.knownCommit === "string" ? result.body.knownCommit : null;
          const checked = await inspectPublicGitHubSkillSource({ repository, path, knownCommit });
          if (!checked.ok) return json(checked, 400);
          return json(checked);
        }
        const { title: rawTitle, body: rawSource } = result.body;
        const title = typeof rawTitle === "string" ? rawTitle.replace(/[\r\n]+/g, " ").trim().slice(0, 80) : "From chat";
        const source = typeof rawSource === "string" ? rawSource.trim() : "";
        if (!source || source.length > 8000) {
          return json({ ok: false, error: "Provide proposal text of 1 to 8,000 characters." }, 400);
        }
        if (/private key|BEGIN [A-Z ]*PRIVATE|sk-live|xai-|api[_-]?key\s*[:=]/i.test(title + "\n" + source)) {
          return json({ ok: false, error: "Remove credentials before preparing a skill proposal." }, 400);
        }
        const name = slug(title);
        const markdown = [
          "---",
          `name: ${name}`,
          "description: Proposed from chat. Review the scope and behavior before installation.",
          "---",
          "",
          `# ${title || "From chat"}`,
          "",
          source,
          "",
        ].join("\n");
        return json({
          ok: true,
          name,
          markdown,
          note: "Skill proposal prepared for review.",
        });
      },
    },
  },
});
