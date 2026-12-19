import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Sql } from "../db.ts";
import { catalogChanges, harvestSkillDirectories } from "./skills/harvester.ts";
import { skillActionHash } from "./skills/broker.ts";
import { dedupeSkillRecords, parseSkillCatalog, type SkillCatalog, type SkillRecord } from "./skills/registry.ts";
import { parseSkillCatalogText } from "./skills/catalog-text.ts";

const SEED = parseSkillCatalogText(readFileSync(new URL("./skills/catalog.json", import.meta.url), "utf8"));
const DAILY_HARVEST_MS = 24 * 60 * 60 * 1000;

export type SkillForgeEventStatus = "queued" | "running" | "awaiting_approval" | "completed" | "failed" | "unavailable" | "cancelled";

async function globalCatalog(sql: Sql): Promise<SkillCatalog> {
  const rows = await sql.query<{ catalog: SkillCatalog }>("select catalog from mind_skill_forge_harvest_state where id='global'");
  return rows[0]?.catalog ? parseSkillCatalog(rows[0].catalog) : { version: 1, updatedAt: SEED.updatedAt, skills: [] };
}

export async function readSkillForgeCatalog(ownerId: string, sql: Sql): Promise<{ revision: number; catalog: SkillCatalog }> {
  if (!ownerId) throw new Error("Owner identity is required.");
  const [ownerRows, global] = await Promise.all([
    sql.query<{ revision: number; catalog: SkillCatalog }>("select revision,catalog from mind_skill_forge_catalog where owner_id=$1", [ownerId]),
    globalCatalog(sql),
  ]);
  const row = ownerRows[0];
  const ownerCatalog = row?.catalog ? parseSkillCatalog(row.catalog) : SEED;
  const merged = dedupeSkillRecords(ownerCatalog.skills, global.skills);
  return { revision: row?.revision ?? 0, catalog: { version: Math.max(ownerCatalog.version, global.version), updatedAt: global.updatedAt > ownerCatalog.updatedAt ? global.updatedAt : ownerCatalog.updatedAt, skills: merged } };
}

export function safeOwnerEdits(previous: SkillRecord[], submitted: SkillCatalog, allowedMcpBindings: ReadonlySet<string> = new Set()): SkillRecord[] {
  const prior = new Map(previous.map((skill) => [skill.id, skill]));
  return submitted.skills.map((row) => {
    const existing = prior.get(row.id);
    if (existing) {
      // The owner UI can enable, categorize, accept/reject, and change display copy.
      // It cannot silently replace endpoints, permissions, risk, pricing or credentials.
      const endpoint = allowedMcpBindings.has(row.id) && row.endpoint.kind === "mcp" ? row.endpoint : existing.endpoint;
      return { ...existing, name: row.name, category: row.category, secondaryCategories: row.secondaryCategories, subcategory: row.subcategory, description: row.description, enabled: row.enabled, reviewStatus: row.reviewStatus, endpoint, modelRoute: { preferredModel: row.modelRoute.preferredModel, useRecoveredFreeModelFallback: true } };
    }
    if (row.endpoint.kind !== "link" || JSON.stringify(row.permissionScope) !== JSON.stringify(["integration:invoke"]) || row.requiredCredentials.length || row.enabled || row.lastVerifiedAt || row.health !== "unverified" || row.reviewStatus !== "pending") {
      throw new Error("New catalog entries must be disabled, unverified, link-only proposals with no granted permissions or credentials.");
    }
    return row;
  });
}

export async function saveSkillForgeCatalog(ownerId: string, submittedValue: unknown, expectedRevision: number, sql: Sql, now = new Date().toISOString(), allowedMcpBindings: ReadonlySet<string> = new Set()) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error("Reload the current catalog version before saving.");
  const submitted = parseSkillCatalog(submittedValue);
  const current = await readSkillForgeCatalog(ownerId, sql);
  if (current.revision !== expectedRevision) throw new Error("The Skill Forge catalog changed elsewhere. Reload before saving.");
  const skills = safeOwnerEdits(current.catalog.skills, submitted, allowedMcpBindings);
  const catalog: SkillCatalog = parseSkillCatalog({ version: current.catalog.version + 1, updatedAt: now, skills });
  const summary = catalogChanges(current.catalog, catalog);
  if (!sql.transaction) throw new Error("Atomic catalog storage is unavailable.");
  return sql.transaction(async (tx) => {
    await tx.query("insert into mind_skill_forge_catalog(owner_id,revision,catalog,updated_at) values($1,0,$2::jsonb,now()) on conflict(owner_id) do nothing", [ownerId, JSON.stringify(current.catalog)]);
    const rows = await tx.query<{ revision: number }>("update mind_skill_forge_catalog set revision=revision+1,catalog=$3::jsonb,updated_at=$4 where owner_id=$1 and revision=$2 returning revision", [ownerId, expectedRevision, JSON.stringify(catalog), now]);
    if (!rows[0]) throw new Error("The Skill Forge catalog changed elsewhere. Reload before saving.");
    await tx.query("insert into mind_skill_forge_catalog_history(owner_id,version,catalog,change_summary,created_at) values($1,$2,$3::jsonb,$4::jsonb,$5)", [ownerId, rows[0].revision, JSON.stringify(catalog), JSON.stringify(summary), now]);
    return { revision: rows[0].revision, catalog };
  });
}

export async function setSkillForgeScope(ownerId: string, skillId: string, scope: string, granted: boolean, sql: Sql) {
  const { catalog } = await readSkillForgeCatalog(ownerId, sql);
  const skill = catalog.skills.find((row) => row.id === skillId);
  if (!skill || !skill.permissionScope.includes(scope)) throw new Error("That permission scope is not declared by this catalog skill.");
  if (granted) await sql.query("insert into mind_skill_forge_grants(owner_id,skill_id,permission_scope) values($1,$2,$3) on conflict(owner_id,skill_id,permission_scope) do update set granted_at=now(),revoked_at=null", [ownerId, skillId, scope]);
  else await sql.query("update mind_skill_forge_grants set revoked_at=now() where owner_id=$1 and skill_id=$2 and permission_scope=$3", [ownerId, skillId, scope]);
}

export async function readSkillForgeGrantedScopes(ownerId: string, skillId: string, sql: Sql): Promise<Set<string>> {
  const rows = await sql.query<{ permission_scope: string }>("select permission_scope from mind_skill_forge_grants where owner_id=$1 and skill_id=$2 and revoked_at is null", [ownerId, skillId]);
  return new Set(rows.map((row) => row.permission_scope));
}

function approvalSummary(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[nested value omitted]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => approvalSummary(item, depth + 1));
  if (!value || typeof value !== "object") return typeof value === "string" ? value.slice(0, 400) : value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).slice(0, 30).map(([key, child]) => [key, /password|token|secret|credential|api.?key|auth|cookie/i.test(key) ? "[redacted]" : approvalSummary(child, depth + 1)]));
}

export async function requestSkillForgeApproval(ownerId: string, skillId: string, args: Record<string, unknown>, sql: Sql, now = new Date()) {
  const { catalog } = await readSkillForgeCatalog(ownerId, sql);
  const skill = catalog.skills.find((row) => row.id === skillId);
  if (!skill || !skill.enabled || skill.reviewStatus !== "accepted" || !["high", "critical"].includes(skill.risk)) throw new Error("Only an enabled, reviewed high-risk skill can request one-action approval.");
  const approvalId = randomUUID();
  const expiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
  const actionHash = skillActionHash(skillId, args);
  const summary = approvalSummary(args);
  await sql.query("insert into mind_skill_forge_approvals(approval_id,owner_id,skill_id,action_hash,action_summary,status,created_at,expires_at) values($1,$2,$3,$4,$5::jsonb,'pending',$6,$7)", [approvalId, ownerId, skillId, actionHash, JSON.stringify(summary), now.toISOString(), expiresAt]);
  return { approvalId, skillId, expiresAt, actionSummary: summary, text: "A one-use approval request was created for this exact action. It has not run." };
}

export async function decideSkillForgeApproval(ownerId: string, approvalId: string, approved: boolean, sql: Sql, now = new Date()) {
  if (!sql.transaction) throw new Error("Atomic owner approval storage is unavailable.");
  const rows = await sql.transaction(async (tx) => tx.query<{ approval_id: string; skill_id: string; status: string; expires_at: string }>("update mind_skill_forge_approvals set status=$3,decided_at=$4 where approval_id=$1 and owner_id=$2 and status='pending' and expires_at>$4 returning approval_id,skill_id,status,expires_at", [approvalId, ownerId, approved ? "approved" : "denied", now.toISOString()]));
  if (!rows[0]) throw new Error("Approval request is missing, expired, or already decided.");
  return { approvalId: rows[0].approval_id, skillId: rows[0].skill_id, status: rows[0].status, expiresAt: rows[0].expires_at };
}

export async function consumeSkillForgeApproval(input: { ownerId: string; skillId: string; approvalId?: string; actionHash: string }, sql: Sql, now = new Date()) {
  if (!input.approvalId || !sql.transaction) return false;
  const rows = await sql.transaction(async (tx) => tx.query<{ approval_id: string }>("update mind_skill_forge_approvals set status='used',decided_at=$5 where approval_id=$1 and owner_id=$2 and skill_id=$3 and action_hash=$4 and status='approved' and expires_at>$5 returning approval_id", [input.approvalId, input.ownerId, input.skillId, input.actionHash, now.toISOString()]));
  return Boolean(rows[0]);
}

/** Consume an exact one-use approval and persist its running event as one transaction. */
export async function beginSkillForgeExecution(input: {
  ownerId: string;
  event: { taskId: string; eventId: string; skillId: string; source: string; at: string; detail: Record<string, unknown> };
  approval?: { ownerId: string; skillId: string; approvalId?: string; actionHash: string };
}, sql: Sql, now = new Date()) {
  if (!sql.transaction) throw new Error("Atomic Skill Forge execution storage is unavailable.");
  return sql.transaction(async (tx) => {
    if (input.approval) {
      if (!input.approval.approvalId || input.approval.ownerId !== input.ownerId || input.approval.skillId !== input.event.skillId) return false;
      const consumed = await tx.query<{ approval_id: string }>("update mind_skill_forge_approvals set status='used',decided_at=$5 where approval_id=$1 and owner_id=$2 and skill_id=$3 and action_hash=$4 and status='approved' and expires_at>$5 returning approval_id", [input.approval.approvalId, input.ownerId, input.event.skillId, input.approval.actionHash, now.toISOString()]);
      if (!consumed[0]) return false;
    }
    await recordSkillForgeEvent({ ownerId: input.ownerId, ...input.event, status: "running" }, tx);
    return true;
  });
}

export async function listPendingSkillForgeApprovals(ownerId: string, sql: Sql) {
  return sql.query("select approval_id as \"approvalId\",skill_id as \"skillId\",action_summary as \"actionSummary\",status,created_at as \"createdAt\",expires_at as \"expiresAt\" from mind_skill_forge_approvals where owner_id=$1 and status='pending' and expires_at>now() order by created_at desc limit 30", [ownerId]);
}

export async function recordSkillForgeEvent(input: { ownerId: string; taskId: string; skillId: string; source: string; status: SkillForgeEventStatus; detail?: Record<string, unknown>; eventId?: string; at?: string }, sql: Sql) {
  const event = {
    ownerId: input.ownerId, taskId: input.taskId, skillId: input.skillId, source: input.source.slice(0, 160), status: input.status,
    detail: input.detail ?? {}, eventId: input.eventId ?? randomUUID(), at: input.at ?? new Date().toISOString(),
  };
  await sql.query("insert into mind_skill_forge_events(owner_id,event_id,task_id,skill_id,source,status,event_at,detail) values($1,$2,$3,$4,$5,$6,$7,$8::jsonb)", [event.ownerId, event.eventId, event.taskId, event.skillId, event.source, event.status, event.at, JSON.stringify(event.detail)]);
  return event;
}

export async function listSkillForgeEvents(ownerId: string, taskId: string | null, sql: Sql) {
  return sql.query("select event_id as \"eventId\",task_id as \"taskId\",skill_id as \"skillId\",source,status,event_at as at,detail from mind_skill_forge_events where owner_id=$1 and ($2::text is null or task_id=$2) order by event_at desc limit 100", [ownerId, taskId]);
}

/** Called only from the hosted worker. The locked due row makes concurrent worker passes idempotent. */
export async function runScheduledSkillForgeHarvest(
  sql: Sql,
  now: string,
  fetch?: typeof globalThis.fetch,
  options: {
    harvest?: typeof harvestSkillDirectories;
    leaseMs?: number;
    retryMs?: number;
  } = {},
) {
  if (!sql.transaction) throw new Error("Skill harvesting requires a transactional worker database.");
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error("Invalid worker timestamp.");
  const leaseMs = Math.max(30_000, Math.min(options.leaseMs ?? 5 * 60_000, 30 * 60_000));
  const retryMs = Math.max(30_000, Math.min(options.retryMs ?? 5 * 60_000, 60 * 60_000));
  const leaseToken = randomUUID();
  const claimed = await sql.transaction(async (tx) => {
    await tx.query("insert into mind_skill_forge_harvest_state(id) values('global') on conflict(id) do nothing");
    const [state] = await tx.query<{ revision: number; catalog: SkillCatalog; next_run_at: string | null; lease_until: string | null }>(
      "select revision,catalog,next_run_at,lease_until from mind_skill_forge_harvest_state where id='global' for update",
    );
    if (!state) return { skipped: "missing" as const };
    if (state.next_run_at && Date.parse(state.next_run_at) > nowMs) return { skipped: "not_due" as const };
    if (state.lease_until && Date.parse(state.lease_until) > nowMs) return { skipped: "leased" as const };
    const leaseUntil = new Date(nowMs + leaseMs).toISOString();
    await tx.query(
      "update mind_skill_forge_harvest_state set lease_token=$1,lease_until=$2 where id='global'",
      [leaseToken, leaseUntil],
    );
    return { revision: state.revision, catalog: parseSkillCatalog(state.catalog), leaseToken };
  });
  if ("skipped" in claimed) return { skipped: true, reason: claimed.skipped };
  const harvest = options.harvest ?? harvestSkillDirectories;
  try {
    const result = await harvest({ current: claimed.catalog, ...(fetch ? { fetch: fetch as never } : {}), now });
    const committed = await sql.transaction(async (tx) => {
      const nextRun = new Date(nowMs + DAILY_HARVEST_MS).toISOString();
      const rows = await tx.query<{ revision: number }>(
        "update mind_skill_forge_harvest_state set revision=revision+1,catalog=$2::jsonb,last_run_at=$3,next_run_at=$4,source_results=$5::jsonb,lease_token=null,lease_until=null where id='global' and revision=$1 and lease_token=$6 returning revision",
        [claimed.revision, JSON.stringify(result.catalog), now, nextRun, JSON.stringify(result.sources), leaseToken],
      );
      if (!rows[0]) return false;
      const summary = catalogChanges(claimed.catalog, result.catalog);
      await tx.query(
        "insert into mind_skill_forge_harvest_history(version,catalog,change_summary,source_results,created_at) values($1,$2::jsonb,$3::jsonb,$4::jsonb,$5) on conflict(version) do nothing",
        [rows[0].revision, JSON.stringify(result.catalog), JSON.stringify(summary), JSON.stringify(result.sources), now],
      );
      return true;
    });
    if (!committed) return { skipped: true, reason: "lease_lost" as const };
    return { skipped: false, version: claimed.revision + 1, sources: result.sources, newSkillIds: result.newSkillIds, staleSkillIds: result.staleSkillIds };
  } catch (error) {
    // A normal failure releases the lease and schedules a short retry. If the
    // process dies before this cleanup, lease_until expires and another worker
    // can safely reclaim the still-due row.
    try {
      await sql.transaction(async (tx) => {
        await tx.query(
          "update mind_skill_forge_harvest_state set next_run_at=$1,lease_token=null,lease_until=null where id='global' and revision=$2 and lease_token=$3",
          [new Date(nowMs + retryMs).toISOString(), claimed.revision, leaseToken],
        );
      });
    } catch {
      // Keep the original harvest/persistence error. The expiring lease is the
      // recovery path if the cleanup transaction is unavailable too.
    }
    throw error;
  }
}

export async function skillForgeHarvestStatus(sql: Sql) {
  const rows = await sql.query<{ revision: number; last_run_at: string | null; next_run_at: string | null; source_results: unknown }>("select revision,last_run_at,next_run_at,source_results from mind_skill_forge_harvest_state where id='global'");
  const row = rows[0];
  return row ? { version: row.revision, lastRunAt: row.last_run_at, nextRunAt: row.next_run_at, sources: row.source_results } : { version: 0, lastRunAt: null, nextRunAt: null, sources: [] };
}
