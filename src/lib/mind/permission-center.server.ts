/**
 * Durable, owner-scoped server store and unified gate for Roadmap System 1
 * (Permission Center, proof/build-order-roadmap.pdf) and the Trust Boundary Brief
 * (proof/trust-boundary-brief.pdf).
 *
 * Credentials (AI Hub), hosted file reads/writes/deletes, terminal commands,
 * Build Engine ACP actions, and paired PC approval requests all record into
 * and check against this same Permission Center.
 *
 * Website code can never grant Windows OS permissions: windowsPermissionGranted
 * is always forced to false.
 */

import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localDataPath } from "../local-data.ts";
import { readHaltState, setDurableHalt } from "./halt.server.ts";
import { runHostedFileOperation } from "./kimi/hosted-files.server.ts";
import { machineRequired } from "./kimi/account-workspace.ts";
import { createHostedTerminalApproval, runHostedTerminal } from "./kimi/hosted/shell.server.ts";
import {
  WINDOWS_PERMISSION_NOT_GRANTED,
  approvePermission,
  authorizeAndRun,
  createPermissionCenterState,
  denyPermission,
  formatExactPermissionAction,
  limitPermission,
  parsePermissionCenter,
  requestPermission,
  revokePermission,
  serializePermissionCenter,
  setEmergencyStop,
  type PermissionActionKind,
  type PermissionActor,
  type PermissionCenterState,
  type PermissionEvent,
  type PermissionRecord,
} from "./permission-center.ts";

let customDirectory: string | null = null;

export function setPermissionCenterDirectory(dir: string | null) {
  customDirectory = dir;
}

function storeDir(): string {
  return customDirectory ?? localDataPath("mind-permission-center");
}

function ownerFile(ownerId: string): string {
  const hash = createHash("sha256").update(ownerId).digest("hex");
  return join(storeDir(), `${hash}.json`);
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function readRawState(ownerId: string): PermissionCenterState {
  try {
    const file = ownerFile(ownerId);
    if (isSymlink(file)) return createPermissionCenterState();
    const raw = readFileSync(file, "utf8");
    return parsePermissionCenter(raw);
  } catch {
    return createPermissionCenterState();
  }
}

function writeRawState(ownerId: string, state: PermissionCenterState): boolean {
  const dir = storeDir();
  const file = ownerFile(ownerId);
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (isSymlink(dir) || isSymlink(file)) return false;
    writeFileSync(tmp, serializePermissionCenter(state), { encoding: "utf8", mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
    return true;
  } catch {
    try { rmSync(tmp, { force: true }); } catch { /* best-effort cleanup */ }
    return false;
  }
}

function isActor(value: unknown): PermissionActor {
  if (value === "owner" || value === "eve" || value === "agent" || value === "system") return value;
  return "system";
}

function isActionKind(value: unknown): value is PermissionActionKind {
  return (
    value === "file_read" ||
    value === "file_write" ||
    value === "file_delete" ||
    value === "terminal" ||
    value === "provider_key" ||
    value === "pc_file" ||
    value === "pc_mouse" ||
    value === "pc_keyboard" ||
    value === "pc_screen" ||
    value === "pc_browser" ||
    value === "background_mic"
  );
}

export type PermissionCenterDeps = {
  readHalt?: (ownerId: string) => Promise<"on" | "off" | "unknown">;
  setHalt?: (ownerId: string, on: boolean) => Promise<{ ok: true; halted: boolean } | { ok: false; error: string }>;
  hostedRoot?: string;
  hostedFileOp?: typeof runHostedFileOperation;
  createTerminalApproval?: typeof createHostedTerminalApproval;
  runTerminal?: typeof runHostedTerminal;
};

/**
 * Load the owner's Permission Center state synchronized with authoritative
 * emergency stop state. `"unknown"` fails closed as halted (`true`).
 */
export async function loadPermissionCenter(
  ownerId: string,
  deps: Pick<PermissionCenterDeps, "readHalt"> = {},
): Promise<{ state: PermissionCenterState; haltState: "on" | "off" | "unknown" }> {
  const haltState = await (deps.readHalt ?? readHaltState)(ownerId);
  const stored = readRawState(ownerId);
  return {
    haltState,
    state: {
      ...stored,
      emergencyStopOn: haltState !== "off",
      windowsStatusNote: WINDOWS_PERMISSION_NOT_GRANTED,
    },
  };
}

/**
 * Save Permission Center state after an operation such as Build Engine acceptance.
 */
export function savePermissionCenterState(ownerId: string, state: PermissionCenterState): boolean {
  return writeRawState(ownerId, {
    ...state,
    windowsStatusNote: WINDOWS_PERMISSION_NOT_GRANTED,
    records: state.records.map((record) => ({
      ...record,
      windowsPermissionGranted: false,
      windowsStatusNote: WINDOWS_PERMISSION_NOT_GRANTED,
    })),
  });
}

/**
 * Lightweight audit/record hook called by AI Hub credentials, Build Engine file/terminal
 * routes, ACP runtime, and paired PC approval/deny routes so all four roadmap systems
 * report into the same Permission Center. Never throws so callers keep operating cleanly.
 */
export async function recordPermissionCenterEvent(
  ownerId: string,
  input: {
    requester: string;
    action: PermissionActionKind;
    target: string;
    kind: PermissionEvent["kind"];
    actor: PermissionActor;
    detail: string;
    status?: PermissionRecord["status"];
    approvedExactAction?: string | null;
    emergencyStopOn?: boolean;
  },
  deps: Pick<PermissionCenterDeps, "readHalt"> = {},
): Promise<void> {
  try {
    const haltState = input.emergencyStopOn === undefined
      ? await (deps.readHalt ?? readHaltState)(ownerId)
      : input.emergencyStopOn ? "on" : "off";
    const stopOn = haltState !== "off";
    const current = readRawState(ownerId);
    const now = new Date().toISOString();
    const target = input.target.trim().slice(0, 500);
    const exactAction = formatExactPermissionAction(input.action, target);
    const status: PermissionRecord["status"] =
      input.status ??
      (input.kind === "approved" || input.kind === "executed"
        ? "approved"
        : input.kind === "denied" || input.kind === "refused"
          ? "denied"
          : input.kind === "revoked"
            ? "revoked"
            : "pending");
    const record: PermissionRecord = {
      id: `perm-${randomUUID().slice(0, 12)}`,
      requester: input.requester.trim().slice(0, 80) || "system",
      action: input.action,
      target,
      exactAction,
      emergencyStopOnAtRequest: stopOn,
      emergencyStopOnAtDecision: status === "pending" ? null : stopOn,
      approvedExactAction: input.approvedExactAction !== undefined
        ? input.approvedExactAction
        : status === "approved"
          ? exactAction
          : null,
      status,
      limit: null,
      windowsPermissionGranted: false,
      windowsStatusNote: WINDOWS_PERMISSION_NOT_GRANTED,
      createdAt: now,
      decidedAt: status === "pending" ? null : now,
      decidedBy: status === "pending" || input.actor !== "owner" ? null : "owner",
      reason: input.detail.slice(0, 400),
    };
    const event: PermissionEvent = {
      at: now,
      kind: input.kind,
      actor: input.actor,
      requestId: record.id,
      exactAction,
      emergencyStopOn: stopOn,
      detail: input.detail.slice(0, 400),
    };
    writeRawState(ownerId, {
      version: 1,
      emergencyStopOn: stopOn,
      windowsStatusNote: WINDOWS_PERMISSION_NOT_GRANTED,
      records: [record, ...current.records].slice(0, 100),
      events: [...current.events.slice(-199), event],
    });
  } catch {
    /* Non-fatal audit write — callers still enforce authoritative stop/approval checks. */
  }
}

export type PermissionApiOutcome = {
  ok: boolean;
  status: number;
  error?: string;
  message?: string;
  result?: unknown;
  record?: PermissionRecord;
  state: PermissionCenterState;
  haltState: "on" | "off" | "unknown";
  ran?: boolean;
};

/**
 * Execute an owner/system mutation against the server-backed Permission Center.
 * Non-owner actors (including "eve") are refused on approve/deny/revoke/limit/stop.
 * Denied, revoked, expired, over-limit, mismatched, halted, and blocked desktop
 * actions never execute.
 */
export async function mutatePermissionCenter(
  ownerId: string,
  body: Record<string, unknown>,
  deps: PermissionCenterDeps = {},
): Promise<PermissionApiOutcome> {
  const { state: current, haltState } = await loadPermissionCenter(ownerId, deps);
  const op = typeof body.action === "string" ? body.action : "";
  const actor = body.actor === undefined ? "owner" : isActor(body.actor);

  if (op === "stop") {
    const on = body.on === true;
    const guard = setEmergencyStop(current, { on, actor });
    if (!guard.ok) {
      writeRawState(ownerId, guard.state);
      return { ok: false, status: 403, error: guard.reason, state: guard.state, haltState };
    }
    const saved = await (deps.setHalt ?? setDurableHalt)(ownerId, on);
    if (!saved.ok) {
      return { ok: false, status: 503, error: saved.error, state: current, haltState };
    }
    const nextState: PermissionCenterState = { ...guard.state, emergencyStopOn: saved.halted };
    writeRawState(ownerId, nextState);
    return {
      ok: true,
      status: 200,
      message: saved.halted
        ? "Emergency stop is ON. Approve and Run are disabled. EVE cannot clear it."
        : "Emergency stop cleared by owner.",
      state: nextState,
      haltState: saved.halted ? "on" : "off",
    };
  }

  if (op === "request") {
    if (!isActionKind(body.permissionAction)) {
      return { ok: false, status: 400, error: "Unsupported permission action kind.", state: current, haltState };
    }
    const target = typeof body.target === "string" ? body.target.trim().slice(0, 500) : "";
    if (!target) {
      return { ok: false, status: 400, error: "target is required.", state: current, haltState };
    }
    const requester = typeof body.requester === "string" && body.requester.trim()
      ? body.requester.trim().slice(0, 80)
      : actor === "eve" ? "eve" : "build-engine";
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "Awaiting owner review.";
    const created = requestPermission(current, {
      id: `perm-${randomUUID().slice(0, 12)}`,
      requester,
      action: body.permissionAction,
      target,
      reason,
    });
    writeRawState(ownerId, created.state);
    return {
      ok: true,
      status: 201,
      record: created.record,
      message: `Recorded request from ${requester}: ${created.record.exactAction}.`,
      state: created.state,
      haltState,
    };
  }

  if (op === "approve") {
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const exactAction = typeof body.exactAction === "string" ? body.exactAction.trim() : "";
    const res = approvePermission(current, { id, actor, exactAction });
    writeRawState(ownerId, res.state);
    return res.ok
      ? { ok: true, status: 200, record: res.record, message: `Approved exact action: ${res.record?.exactAction}.`, state: res.state, haltState }
      : { ok: false, status: 403, error: res.reason, state: res.state, haltState };
  }

  if (op === "deny") {
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : undefined;
    const res = denyPermission(current, { id, actor, reason });
    writeRawState(ownerId, res.state);
    return res.ok
      ? { ok: true, status: 200, record: res.record, message: `Denied ${res.record?.exactAction}. Nothing ran.`, state: res.state, haltState }
      : { ok: false, status: 403, error: res.reason, state: res.state, haltState };
  }

  if (op === "revoke") {
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : undefined;
    const res = revokePermission(current, { id, actor, reason });
    writeRawState(ownerId, res.state);
    return res.ok
      ? { ok: true, status: 200, record: res.record, message: `Revoked ${res.record?.exactAction}. Future runs are blocked.`, state: res.state, haltState }
      : { ok: false, status: 403, error: res.reason, state: res.state, haltState };
  }

  if (op === "limit") {
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const rawLimit = body.limit && typeof body.limit === "object" && !Array.isArray(body.limit)
      ? body.limit as Record<string, unknown>
      : {};
    const limit = {
      ...(rawLimit.maxUses !== undefined ? { maxUses: Number(rawLimit.maxUses) } : {}),
      ...(typeof rawLimit.readOnly === "boolean" ? { readOnly: rawLimit.readOnly } : {}),
      ...(typeof rawLimit.scope === "string" ? { scope: rawLimit.scope } : {}),
      ...(typeof rawLimit.expiresAt === "string" || rawLimit.expiresAt === null ? { expiresAt: rawLimit.expiresAt as string | null } : {}),
    };
    const res = limitPermission(current, { id, actor, limit });
    writeRawState(ownerId, res.state);
    return res.ok
      ? { ok: true, status: 200, record: res.record, message: `Updated limits for ${res.record?.exactAction}.`, state: res.state, haltState }
      : { ok: false, status: 403, error: res.reason, state: res.state, haltState };
  }

  if (op === "execute") {
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const exactAction = typeof body.exactAction === "string" ? body.exactAction.trim() : "";
    const record = current.records.find((entry) => entry.id === id);
    const hostedAction = record?.action;
    if (record && hostedAction !== "file_read" && hostedAction !== "file_write" && hostedAction !== "file_delete" && hostedAction !== "terminal") {
      const outcome = await authorizeAndRun(current, { id, exactAction }, () => {
        throw new Error("Non-hosted actions cannot run directly from the website.");
      });
      if (!outcome.ran) {
        writeRawState(ownerId, outcome.state);
        return { ok: false, status: 403, ran: false, error: outcome.reason, state: outcome.state, haltState };
      }
    }
    if (hostedAction === "terminal" && ownerId !== "dev-user") {
      return { ok: false, status: 409, ran: false, error: machineRequired, state: current, haltState };
    }
    const content = typeof body.content === "string" ? body.content : "permission-center-verified\n";
    const expectedRevision = typeof body.expectedRevision === "string" ? body.expectedRevision : undefined;
    const expectedMissing = body.expectedMissing === true;
    const fileOp = deps.hostedFileOp ?? runHostedFileOperation;
    const mkApproval = deps.createTerminalApproval ?? createHostedTerminalApproval;
    const runTerm = deps.runTerminal ?? runHostedTerminal;
    const fileDeps = deps.hostedRoot ? { root: deps.hostedRoot } : undefined;

    const outcome = await authorizeAndRun(current, { id, exactAction }, async () => {
      if (!record) throw new Error("Permission request was not found.");
      if (record.action === "file_read") {
        const res = await fileOp({ operation: "read", path: record.target }, ownerId, fileDeps);
        const data = (await res.json()) as { ok?: boolean; content?: string; revision?: string; error?: string };
        return { ok: Boolean(data.ok), httpStatus: res.status, data };
      }
      if (record.action === "file_write") {
        const payload = expectedRevision
          ? { operation: "write", path: record.target, content, expectedRevision }
          : { operation: "write", path: record.target, content, expectedMissing: true };
        const res = await fileOp(payload, ownerId, fileDeps);
        const data = (await res.json()) as { ok?: boolean; path?: string; revision?: string; error?: string };
        if (!data.ok && res.status === 409 && !expectedRevision && !expectedMissing) {
          return { ok: false, httpStatus: res.status, data: { ok: false, error: "File already exists. Pass expectedRevision to overwrite it." } };
        }
        return { ok: Boolean(data.ok), httpStatus: res.status, data };
      }
      if (record.action === "file_delete") {
        let revision = expectedRevision;
        if (!revision) {
          const readRes = await fileOp({ operation: "read", path: record.target }, ownerId, fileDeps);
          const readData = (await readRes.json()) as { ok?: boolean; revision?: string; error?: string };
          if (!readData.ok || !readData.revision) return { ok: false, httpStatus: readRes.status, data: readData };
          revision = readData.revision;
        }
        const res = await fileOp({ operation: "delete", path: record.target, confirm: true, expectedRevision: revision }, ownerId, fileDeps);
        const data = (await res.json()) as { ok?: boolean; path?: string; error?: string };
        return { ok: Boolean(data.ok), httpStatus: res.status, data };
      }
      const approval = mkApproval(record.target);
      const term = await runTerm({ id: approval.id, token: approval.token, command: record.target });
      return { ok: term.ok, httpStatus: term.ok ? 200 : 400, data: term };
    });

    writeRawState(ownerId, outcome.state);
    if (!outcome.ran) {
      return { ok: false, status: 403, ran: false, error: outcome.reason, state: outcome.state, haltState };
    }
    return {
      ok: outcome.value.ok,
      status: outcome.value.ok ? 200 : outcome.value.httpStatus || 400,
      ran: true,
      result: outcome.value.data,
      message: outcome.value.ok
        ? `Executed approved hosted action: ${exactAction}.`
        : String((outcome.value.data as { error?: unknown })?.error || `Hosted action ${exactAction} failed.`),
      state: outcome.state,
      haltState,
    };
  }

  return { ok: false, status: 400, error: "Unknown Permission Center action.", state: current, haltState };
}
