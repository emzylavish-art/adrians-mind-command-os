import { redactSecrets } from "../frontier-2031.ts";
import type { Workspace } from "../types.ts";

export type TimelineEventKind =
  | "chat_message"
  | "agent_run"
  | "run_event"
  | "schedule_occurrence"
  | "usage_receipt"
  | "audit_entry"
  | "project_event"
  | "memory_revision"
  | "recovery_item"
  | "sync_conflict";

export type TimelineItem = {
  id: string;
  at: string;
  atMs: number;
  kind: TimelineEventKind;
  severity: "info" | "warn" | "critical";
  title: string;
  detail: string;
  entityId: string;
  projectId: string | null;
  chatId: string | null;
  agentId: string | null;
  causalKey: string | null;
};

export type TimelineQuery = {
  includeTemporaryChats?: boolean;
  kinds?: readonly TimelineEventKind[];
  projectId?: string | null;
  agentId?: string | null;
  chatId?: string | null;
  onlyIssues?: boolean;
  search?: string;
  since?: string;
  until?: string;
  limit?: number;
  offset?: number;
};

export type ActivityTimelineResult = {
  totalMatched: number;
  excludedTemporaryChats: number;
  items: TimelineItem[];
  causalGroups: Array<{ causalKey: string; count: number; itemIds: string[] }>;
  dailyCadence: Array<{ day: string; count: number; issueCount: number }>;
};

function clean(value: string, max = 140): string {
  return redactSecrets(value).replace(/\s+/g, " ").trim().slice(0, max);
}

function parseMs(at: string | undefined | null): number | null {
  if (!at) return null;
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : null;
}

export function buildActivityTimeline(ws: Workspace, query: TimelineQuery = {}): ActivityTimelineResult {
  const includeTemp = query.includeTemporaryChats === true;
  const items: TimelineItem[] = [];
  let excludedTemporaryChats = 0;

  const push = (item: Omit<TimelineItem, "atMs" | "title" | "detail"> & { title: string; detail: string }) => {
    const atMs = parseMs(item.at);
    if (atMs === null) return;
    items.push({ ...item, atMs, title: clean(item.title, 100), detail: clean(item.detail, 180) });
  };

  for (const chat of ws.chats) {
    if (chat.temporary && !includeTemp) { excludedTemporaryChats++; continue; }
    for (const msg of chat.messages.slice(-40)) {
      push({
        id: `msg:${chat.id}:${msg.id}`, at: msg.at, kind: "chat_message",
        severity: msg.kind === "error" || msg.delivery === "failed" ? "warn" : "info",
        title: `${msg.role === "user" ? "User" : "Assistant"} in "${chat.title}"`,
        detail: msg.content,
        entityId: msg.id, projectId: chat.projectId, chatId: chat.id, agentId: chat.agentId ?? null,
        causalKey: msg.executionId ?? msg.deliveryOperationId ?? null,
      });
    }
  }

  for (const run of ws.runs) {
    const sev = run.state === "failed" || run.stopDispatchOutcome === "outcome_unknown"
      ? "critical"
      : run.state === "waiting_approval" || run.state === "paused" ? "warn" : "info";
    push({
      id: `run:${run.id}`, at: run.updatedAt, kind: "agent_run", severity: sev,
      title: `Run ${run.state}: ${run.goal}`, detail: run.error || run.result || `step ${run.step}/${run.maxSteps}`,
      entityId: run.id, projectId: run.execution?.projectId ?? run.definition?.projectId ?? null,
      chatId: run.chatId ?? null, agentId: run.agentId, causalKey: run.parentId ?? run.id,
    });
  }

  for (const ev of ws.runEvents.slice(-120)) {
    push({
      id: `runev:${ev.id}`, at: ev.at, kind: "run_event",
      severity: /fail|error|block/i.test(ev.kind) ? "warn" : "info",
      title: `Run event: ${ev.kind}`, detail: ev.detail,
      entityId: ev.id, projectId: null, chatId: null, agentId: null, causalKey: ev.runId,
    });
  }

  for (const job of ws.schedules) {
    for (const occ of job.occurrences ?? []) {
      push({
        id: `occ:${job.id}:${occ.id}`, at: occ.updatedAt, kind: "schedule_occurrence",
        severity: occ.state === "failed" || occ.deliveryError ? "warn" : "info",
        title: `Schedule "${job.name}" → ${occ.state}`, detail: occ.deliveryError || occ.detail,
        entityId: occ.id, projectId: null, chatId: occ.destinationChatId ?? job.chatId ?? null, agentId: job.agentId,
        causalKey: occ.runId ?? `sched:${job.id}`,
      });
    }
  }

  for (const u of ws.usage.slice(-120)) {
    const tokens = Number.isFinite(u.promptTokens) && Number.isFinite(u.completionTokens) ? (u.promptTokens ?? 0) + (u.completionTokens ?? 0) : null;
    push({
      id: `usage:${u.id}`, at: u.at, kind: "usage_receipt",
      severity: u.outcome === "failed" || u.outcome === "unknown" ? "warn" : "info",
      title: `Usage ${u.model} (${u.kind})`, detail: tokens === null ? `${u.outcome ?? "recorded"}` : `${tokens} tokens (${u.outcome ?? "recorded"})`,
      entityId: u.id, projectId: null, chatId: u.chatId, agentId: null,
      causalKey: u.executionId ?? u.operationId ?? null,
    });
  }

  for (const a of ws.audit.slice(-120)) {
    push({
      id: `audit:${a.id}`, at: a.at, kind: "audit_entry",
      severity: /fail|deny|block|error/i.test(a.result) ? "warn" : "info",
      title: `Audit: ${a.action}`, detail: `${a.target} → ${a.result}`,
      entityId: a.id, projectId: null, chatId: null, agentId: null, causalKey: null,
    });
  }

  for (const p of ws.projects) {
    for (const ev of (p.events ?? []).slice(-40)) {
      push({
        id: `pev:${p.id}:${ev.id}`, at: ev.at, kind: "project_event", severity: "info",
        title: `Project "${p.name}"`, detail: ev.detail,
        entityId: ev.id, projectId: p.id, chatId: null, agentId: null, causalKey: null,
      });
    }
  }

  for (const m of ws.memories) {
    push({
      id: `mem:${m.id}`, at: m.updatedAt, kind: "memory_revision", severity: "info",
      title: `Memory (${m.authority ?? "unreviewed"})`,
      detail: m.supersedesIds?.length ? `${m.text} [supersedes ${m.supersedesIds.join(", ")}]` : m.text,
      entityId: m.id, projectId: m.projectId, chatId: m.chatId, agentId: null,
      causalKey: m.supersedesIds?.[0] ?? m.id,
    });
  }

  for (const r of ws.recovery ?? []) {
    push({
      id: `rec:${r.id}`, at: r.at, kind: "recovery_item",
      severity: r.state === "open" ? "critical" : "info",
      title: `Recovery (${r.state}): ${r.action}`, detail: r.message,
      entityId: r.id, projectId: null, chatId: r.chatId ?? null, agentId: null, causalKey: r.operationId ?? null,
    });
  }

  const kindSet = query.kinds?.length ? new Set(query.kinds) : null;
  const search = query.search?.trim().toLowerCase() ?? "";
  const sinceMs = parseMs(query.since);
  const untilMs = parseMs(query.until);

  const filtered = items
    .filter((item) => (!kindSet || kindSet.has(item.kind)))
    .filter((item) => (query.projectId === undefined || item.projectId === query.projectId))
    .filter((item) => (query.agentId === undefined || item.agentId === query.agentId))
    .filter((item) => (query.chatId === undefined || item.chatId === query.chatId))
    .filter((item) => (!query.onlyIssues || item.severity !== "info"))
    .filter((item) => (sinceMs === null || item.atMs >= sinceMs))
    .filter((item) => (untilMs === null || item.atMs <= untilMs))
    .filter((item) => (!search || `${item.title} ${item.detail}`.toLowerCase().includes(search)))
    .sort((a, b) => b.atMs - a.atMs || a.id.localeCompare(b.id));

  const offset = Number.isFinite(query.offset) ? Math.max(0, Math.floor(query.offset ?? 0)) : 0;
  const limit = Number.isFinite(query.limit) ? Math.max(1, Math.min(200, Math.floor(query.limit ?? 60))) : 60;
  const page = filtered.slice(offset, offset + limit);

  const groups = new Map<string, string[]>();
  const days = new Map<string, { count: number; issueCount: number }>();
  for (const item of filtered) {
    if (item.causalKey) {
      const list = groups.get(item.causalKey) ?? [];
      list.push(item.id);
      groups.set(item.causalKey, list);
    }
    const day = item.at.slice(0, 10);
    const cur = days.get(day) ?? { count: 0, issueCount: 0 };
    cur.count++;
    if (item.severity !== "info") cur.issueCount++;
    days.set(day, cur);
  }

  return {
    totalMatched: filtered.length,
    excludedTemporaryChats,
    items: page,
    causalGroups: [...groups.entries()]
      .filter(([, ids]) => ids.length >= 2)
      .map(([causalKey, itemIds]) => ({ causalKey, count: itemIds.length, itemIds: itemIds.slice(0, 10) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 15),
    dailyCadence: [...days.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-14)
      .map(([day, stats]) => ({ day, ...stats })),
  };
}
