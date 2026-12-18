/**
 * Unified Permission Center for Roadmap System 1 (proof/build-order-roadmap.pdf)
 * and the Trust Boundary Brief (proof/trust-boundary-brief.pdf).
 *
 * Every request records:
 *  - who asked (requester)
 *  - what they want (action + target + exactAction)
 *  - whether the owner approved that exact action
 *  - whether the emergency stop is on
 *  - whether Windows granted an OS permission (always false in the website)
 *
 * Owner-only controls: approve, deny, revoke, limit, and emergency stop.
 * EVE cannot approve, deny, revoke, limit, press, or clear the emergency stop.
 */

export type PermissionActor = "owner" | "eve" | "agent" | "system";

export type PermissionStatus = "pending" | "approved" | "denied" | "revoked" | "limited";

export type PermissionActionKind =
  | "file_read"
  | "file_write"
  | "file_delete"
  | "terminal"
  | "provider_key"
  | "pc_file"
  | "pc_mouse"
  | "pc_keyboard"
  | "pc_screen"
  | "pc_browser"
  | "background_mic";

export interface PermissionLimit {
  maxUses?: number;
  usedCount: number;
  readOnly?: boolean;
  scope?: string;
  expiresAt?: string | null;
}

export interface PermissionEvent {
  at: string;
  kind:
    | "requested"
    | "approved"
    | "denied"
    | "revoked"
    | "limited"
    | "executed"
    | "refused"
    | "stop_changed";
  actor: PermissionActor;
  requestId?: string;
  exactAction?: string;
  emergencyStopOn: boolean;
  detail: string;
}

export interface PermissionRecord {
  id: string;
  requester: string;
  action: PermissionActionKind;
  target: string;
  exactAction: string;
  emergencyStopOnAtRequest: boolean;
  emergencyStopOnAtDecision: boolean | null;
  approvedExactAction: string | null;
  status: PermissionStatus;
  limit: PermissionLimit | null;
  /** Website code can never grant a Windows OS permission. */
  windowsPermissionGranted: false;
  windowsStatusNote: string;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: "owner" | null;
  reason: string;
}

export interface PermissionCenterState {
  version: 1;
  emergencyStopOn: boolean;
  windowsStatusNote: string;
  records: PermissionRecord[];
  events: PermissionEvent[];
}

export type PermissionMutationResult =
  | { ok: true; state: PermissionCenterState; record?: PermissionRecord }
  | { ok: false; state: PermissionCenterState; reason: string };

export const WINDOWS_PERMISSION_NOT_GRANTED =
  "Windows has not granted this permission. The website cannot grant OS permissions.";

export const ALWAYS_BLOCKED_WEB_ACTIONS: ReadonlySet<PermissionActionKind> = new Set([
  "pc_mouse",
  "pc_keyboard",
  "pc_screen",
  "pc_browser",
  "background_mic",
]);

const MUTATING_ACTIONS: ReadonlySet<PermissionActionKind> = new Set([
  "file_write",
  "file_delete",
  "terminal",
  "provider_key",
]);

function nextId(prefix: string, state: PermissionCenterState): string {
  return `${prefix}-${state.records.length + 1}-${state.events.length + 1}`;
}

export function formatExactPermissionAction(action: PermissionActionKind, target: string): string {
  return `${action} ${target.trim()}`.trim();
}

export function createPermissionCenterState(options: { emergencyStopOn?: boolean } = {}): PermissionCenterState {
  return {
    version: 1,
    emergencyStopOn: Boolean(options.emergencyStopOn),
    windowsStatusNote: WINDOWS_PERMISSION_NOT_GRANTED,
    records: [],
    events: [],
  };
}

export function permissionCenterKey(ownerId: string): string {
  return `amcos.permission-center.v1.${encodeURIComponent(ownerId)}`;
}

function appendEvent(state: PermissionCenterState, event: PermissionEvent): PermissionEvent[] {
  return [...state.events.slice(-199), event];
}

function refuseNonOwner(
  state: PermissionCenterState,
  actor: PermissionActor,
  attempted: string,
  requestId: string | undefined,
  now: string,
): PermissionMutationResult {
  const reason =
    actor === "eve"
      ? `EVE cannot ${attempted}. Only the owner can control permissions or the emergency stop.`
      : `Only the owner can ${attempted}.`;
  return {
    ok: false,
    reason,
    state: {
      ...state,
      events: appendEvent(state, {
        at: now,
        kind: "refused",
        actor,
        requestId,
        emergencyStopOn: state.emergencyStopOn,
        detail: reason,
      }),
    },
  };
}

export function setEmergencyStop(
  state: PermissionCenterState,
  input: { on: boolean; actor: PermissionActor; now?: string },
): PermissionMutationResult {
  const now = input.now ?? new Date().toISOString();
  if (input.actor !== "owner") {
    return refuseNonOwner(state, input.actor, input.on ? "press the emergency stop" : "clear the emergency stop", undefined, now);
  }
  const detail = input.on
    ? "Owner turned the emergency stop ON. Approve and Run are disabled."
    : "Owner cleared the emergency stop.";
  return {
    ok: true,
    state: {
      ...state,
      emergencyStopOn: input.on,
      events: appendEvent(state, {
        at: now,
        kind: "stop_changed",
        actor: "owner",
        emergencyStopOn: input.on,
        detail,
      }),
    },
  };
}

export function requestPermission(
  state: PermissionCenterState,
  input: {
    requester: string;
    action: PermissionActionKind;
    target: string;
    reason?: string;
    id?: string;
    now?: string;
  },
): { state: PermissionCenterState; record: PermissionRecord } {
  const now = input.now ?? new Date().toISOString();
  const target = input.target.trim();
  const exactAction = formatExactPermissionAction(input.action, target);
  const record: PermissionRecord = {
    id: input.id ?? nextId("perm", state),
    requester: input.requester.trim() || "unknown",
    action: input.action,
    target,
    exactAction,
    emergencyStopOnAtRequest: state.emergencyStopOn,
    emergencyStopOnAtDecision: null,
    approvedExactAction: null,
    status: "pending",
    limit: null,
    windowsPermissionGranted: false,
    windowsStatusNote: WINDOWS_PERMISSION_NOT_GRANTED,
    createdAt: now,
    decidedAt: null,
    decidedBy: null,
    reason: input.reason?.trim() || "Awaiting owner decision.",
  };
  return {
    record,
    state: {
      ...state,
      records: [record, ...state.records].slice(0, 100),
      events: appendEvent(state, {
        at: now,
        kind: "requested",
        actor: record.requester === "eve" ? "eve" : record.requester === "owner" ? "owner" : "agent",
        requestId: record.id,
        exactAction,
        emergencyStopOn: state.emergencyStopOn,
        detail: `${record.requester} requested ${exactAction}.`,
      }),
    },
  };
}

function updateRecord(state: PermissionCenterState, record: PermissionRecord): PermissionRecord[] {
  return state.records.map((entry) => (entry.id === record.id ? record : entry));
}

export function approvePermission(
  state: PermissionCenterState,
  input: { id: string; actor: PermissionActor; exactAction: string; now?: string },
): PermissionMutationResult {
  const now = input.now ?? new Date().toISOString();
  if (input.actor !== "owner") {
    return refuseNonOwner(state, input.actor, "approve a permission", input.id, now);
  }
  const existing = state.records.find((entry) => entry.id === input.id);
  if (!existing) return { ok: false, state, reason: "Permission request was not found." };
  if (state.emergencyStopOn) {
    return {
      ok: false,
      reason: "Emergency stop is on. Approval is disabled until you clear it.",
      state: {
        ...state,
        events: appendEvent(state, {
          at: now,
          kind: "refused",
          actor: "owner",
          requestId: existing.id,
          exactAction: existing.exactAction,
          emergencyStopOn: true,
          detail: "Approval refused because emergency stop is on.",
        }),
      },
    };
  }
  if (ALWAYS_BLOCKED_WEB_ACTIONS.has(existing.action)) {
    return {
      ok: false,
      reason: `${WINDOWS_PERMISSION_NOT_GRANTED} ${existing.action} stays refused on the website.`,
      state: {
        ...state,
        events: appendEvent(state, {
          at: now,
          kind: "refused",
          actor: "owner",
          requestId: existing.id,
          exactAction: existing.exactAction,
          emergencyStopOn: false,
          detail: `Blocked desktop/background action ${existing.action} cannot be approved from the website.`,
        }),
      },
    };
  }
  if (input.exactAction.trim() !== existing.exactAction) {
    return {
      ok: false,
      state,
      reason: `Approval text does not match the exact requested action (${existing.exactAction}).`,
    };
  }
  const updated: PermissionRecord = {
    ...existing,
    status: "approved",
    approvedExactAction: existing.exactAction,
    emergencyStopOnAtDecision: false,
    decidedAt: now,
    decidedBy: "owner",
    reason: "Approved by owner for this exact action only.",
    windowsPermissionGranted: false,
    windowsStatusNote: WINDOWS_PERMISSION_NOT_GRANTED,
  };
  return {
    ok: true,
    record: updated,
    state: {
      ...state,
      records: updateRecord(state, updated),
      events: appendEvent(state, {
        at: now,
        kind: "approved",
        actor: "owner",
        requestId: updated.id,
        exactAction: updated.exactAction,
        emergencyStopOn: false,
        detail: `Owner approved exact action ${updated.exactAction}.`,
      }),
    },
  };
}

export function denyPermission(
  state: PermissionCenterState,
  input: { id: string; actor: PermissionActor; reason?: string; now?: string },
): PermissionMutationResult {
  const now = input.now ?? new Date().toISOString();
  if (input.actor !== "owner") {
    return refuseNonOwner(state, input.actor, "deny a permission", input.id, now);
  }
  const existing = state.records.find((entry) => entry.id === input.id);
  if (!existing) return { ok: false, state, reason: "Permission request was not found." };
  const reason = input.reason?.trim() || "Denied by owner. Nothing will run.";
  const updated: PermissionRecord = {
    ...existing,
    status: "denied",
    approvedExactAction: null,
    emergencyStopOnAtDecision: state.emergencyStopOn,
    decidedAt: now,
    decidedBy: "owner",
    reason,
  };
  return {
    ok: true,
    record: updated,
    state: {
      ...state,
      records: updateRecord(state, updated),
      events: appendEvent(state, {
        at: now,
        kind: "denied",
        actor: "owner",
        requestId: updated.id,
        exactAction: updated.exactAction,
        emergencyStopOn: state.emergencyStopOn,
        detail: `Owner denied ${updated.exactAction}. ${reason}`,
      }),
    },
  };
}

export function revokePermission(
  state: PermissionCenterState,
  input: { id: string; actor: PermissionActor; reason?: string; now?: string },
): PermissionMutationResult {
  const now = input.now ?? new Date().toISOString();
  if (input.actor !== "owner") {
    return refuseNonOwner(state, input.actor, "revoke a permission", input.id, now);
  }
  const existing = state.records.find((entry) => entry.id === input.id);
  if (!existing) return { ok: false, state, reason: "Permission request was not found." };
  const reason = input.reason?.trim() || "Revoked by owner. Future runs are blocked.";
  const updated: PermissionRecord = {
    ...existing,
    status: "revoked",
    approvedExactAction: null,
    emergencyStopOnAtDecision: state.emergencyStopOn,
    decidedAt: now,
    decidedBy: "owner",
    reason,
  };
  return {
    ok: true,
    record: updated,
    state: {
      ...state,
      records: updateRecord(state, updated),
      events: appendEvent(state, {
        at: now,
        kind: "revoked",
        actor: "owner",
        requestId: updated.id,
        exactAction: updated.exactAction,
        emergencyStopOn: state.emergencyStopOn,
        detail: `Owner revoked ${updated.exactAction}. ${reason}`,
      }),
    },
  };
}

export function limitPermission(
  state: PermissionCenterState,
  input: {
    id: string;
    actor: PermissionActor;
    limit: { maxUses?: number; readOnly?: boolean; scope?: string; expiresAt?: string | null };
    now?: string;
  },
): PermissionMutationResult {
  const now = input.now ?? new Date().toISOString();
  if (input.actor !== "owner") {
    return refuseNonOwner(state, input.actor, "limit a permission", input.id, now);
  }
  const existing = state.records.find((entry) => entry.id === input.id);
  if (!existing) return { ok: false, state, reason: "Permission request was not found." };
  if (state.emergencyStopOn) {
    return { ok: false, state, reason: "Emergency stop is on. Permission limits cannot grant access while stopped." };
  }
  if (ALWAYS_BLOCKED_WEB_ACTIONS.has(existing.action)) {
    return { ok: false, state, reason: `${WINDOWS_PERMISSION_NOT_GRANTED} ${existing.action} remains blocked.` };
  }
  if (input.limit.maxUses !== undefined && (!Number.isSafeInteger(input.limit.maxUses) || input.limit.maxUses < 0)) {
    return { ok: false, state, reason: "maxUses must be a non-negative integer." };
  }
  const priorUsed = existing.limit?.usedCount ?? 0;
  const limit: PermissionLimit = {
    ...(input.limit.maxUses !== undefined ? { maxUses: input.limit.maxUses } : {}),
    usedCount: priorUsed,
    ...(input.limit.readOnly !== undefined ? { readOnly: input.limit.readOnly } : {}),
    ...(input.limit.scope !== undefined ? { scope: input.limit.scope.trim() } : {}),
    ...(input.limit.expiresAt !== undefined ? { expiresAt: input.limit.expiresAt } : {}),
  };
  const updated: PermissionRecord = {
    ...existing,
    status: "limited",
    approvedExactAction: existing.exactAction,
    limit,
    emergencyStopOnAtDecision: state.emergencyStopOn,
    decidedAt: now,
    decidedBy: "owner",
    reason: "Limited by owner.",
  };
  return {
    ok: true,
    record: updated,
    state: {
      ...state,
      records: updateRecord(state, updated),
      events: appendEvent(state, {
        at: now,
        kind: "limited",
        actor: "owner",
        requestId: updated.id,
        exactAction: updated.exactAction,
        emergencyStopOn: state.emergencyStopOn,
        detail: `Owner limited ${updated.exactAction}${limit.maxUses !== undefined ? ` (max ${limit.maxUses} use(s))` : ""}${limit.readOnly ? " (read-only)" : ""}${limit.scope ? ` (scope ${limit.scope})` : ""}.`,
      }),
    },
  };
}

export function canExecutePermission(
  state: PermissionCenterState,
  input: { id: string; exactAction: string; nowMs?: number },
): { allowed: true; record: PermissionRecord } | { allowed: false; reason: string } {
  const nowMs = input.nowMs ?? Date.now();
  if (state.emergencyStopOn) {
    return { allowed: false, reason: "Emergency stop is on. Nothing ran." };
  }
  const record = state.records.find((entry) => entry.id === input.id);
  if (!record) {
    return { allowed: false, reason: "Permission request was not found. Nothing ran." };
  }
  if (ALWAYS_BLOCKED_WEB_ACTIONS.has(record.action)) {
    return { allowed: false, reason: `${WINDOWS_PERMISSION_NOT_GRANTED} Nothing ran.` };
  }
  if (record.status === "denied") return { allowed: false, reason: "Permission was denied. Nothing ran." };
  if (record.status === "revoked") return { allowed: false, reason: "Permission was revoked. Nothing ran." };
  if (record.status === "pending") return { allowed: false, reason: "Approve this exact action first. Nothing ran." };
  if (record.approvedExactAction !== input.exactAction.trim() || record.exactAction !== input.exactAction.trim()) {
    return { allowed: false, reason: "Approval does not match this exact action. Nothing ran." };
  }
  if (record.limit) {
    if (record.limit.readOnly && MUTATING_ACTIONS.has(record.action)) {
      return { allowed: false, reason: "Permission is limited to read-only. Nothing ran." };
    }
    if (record.limit.maxUses !== undefined && record.limit.usedCount >= record.limit.maxUses) {
      return { allowed: false, reason: "Permission use limit has been reached. Nothing ran." };
    }
    if (record.limit.scope && !record.target.startsWith(record.limit.scope)) {
      return { allowed: false, reason: `Target is outside allowed scope (${record.limit.scope}). Nothing ran.` };
    }
    if (record.limit.expiresAt) {
      const expiry = Date.parse(record.limit.expiresAt);
      if (!Number.isFinite(expiry) || nowMs > expiry) {
        return { allowed: false, reason: "Permission limit has expired. Nothing ran." };
      }
    }
  }
  return { allowed: true, record };
}

export async function authorizeAndRun<T>(
  state: PermissionCenterState,
  input: { id: string; exactAction: string; now?: string; nowMs?: number },
  executor: () => Promise<T> | T,
): Promise<
  | { ran: true; value: T; state: PermissionCenterState }
  | { ran: false; reason: string; state: PermissionCenterState }
> {
  const now = input.now ?? new Date().toISOString();
  const check = canExecutePermission(state, { id: input.id, exactAction: input.exactAction, nowMs: input.nowMs });
  if (!check.allowed) {
    return {
      ran: false,
      reason: check.reason,
      state: {
        ...state,
        events: appendEvent(state, {
          at: now,
          kind: "refused",
          actor: "system",
          requestId: input.id,
          exactAction: input.exactAction,
          emergencyStopOn: state.emergencyStopOn,
          detail: check.reason,
        }),
      },
    };
  }
  const value = await executor();
  const record = check.record;
  const updated: PermissionRecord = record.limit
    ? { ...record, limit: { ...record.limit, usedCount: record.limit.usedCount + 1 } }
    : record;
  return {
    ran: true,
    value,
    state: {
      ...state,
      records: updateRecord(state, updated),
      events: appendEvent(state, {
        at: now,
        kind: "executed",
        actor: "system",
        requestId: record.id,
        exactAction: record.exactAction,
        emergencyStopOn: state.emergencyStopOn,
        detail: `Executed owner-approved exact action ${record.exactAction}.`,
      }),
    },
  };
}

export function serializePermissionCenter(state: PermissionCenterState): string {
  return JSON.stringify(state);
}

export function parsePermissionCenter(raw: string | null): PermissionCenterState {
  if (!raw) return createPermissionCenterState();
  try {
    const parsed = JSON.parse(raw) as Partial<PermissionCenterState>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.records) || !Array.isArray(parsed.events)) {
      return createPermissionCenterState();
    }
    const records: PermissionRecord[] = parsed.records
      .filter((item): item is PermissionRecord => Boolean(item && typeof item.id === "string" && typeof item.exactAction === "string"))
      .map((item) => ({
        ...item,
        // Never hydrate a spoofed OS grant from browser storage.
        windowsPermissionGranted: false,
        windowsStatusNote: WINDOWS_PERMISSION_NOT_GRANTED,
      }));
    return {
      version: 1,
      emergencyStopOn: Boolean(parsed.emergencyStopOn),
      windowsStatusNote: WINDOWS_PERMISSION_NOT_GRANTED,
      records: records.slice(0, 100),
      events: parsed.events.slice(-200),
    };
  } catch {
    return createPermissionCenterState();
  }
}
