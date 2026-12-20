import { lstatSync, readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { fileRevision } from "./file-revision.ts";
import { getSql, type Sql } from "../../db.ts";
import { restoreMissingWorkspaceFile, workspaceRecoveryTarget } from "./file-recovery.ts";

const SECRET = /(^|\/)\.env($|\.)|(^|\/)credentials?\.(json|txt|pem)$/i;

function safePath(path: string): string | null {
  const clean = path.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.split("/").some((part) => part === ".." || part === ".git") || SECRET.test(clean)) return null;
  return clean;
}

export async function recordKimiAttempt(input: { ownerId: string; status: string; error?: string }): Promise<boolean> {
  try {
    const sql = await getSql();
    const id = randomBytes(8).toString("hex");
    await sql.query(
      "insert into mind_kimi_session (user_id, id, title, status) values ($1, $2, $3, $4)",
      [input.ownerId, id, (input.error || "").slice(0, 180), input.status.slice(0, 40)],
    );
    return true;
  } catch {
    return false;
  }
}

export type KimiFileRevisionSnapshot = { generation: number; revision: string | null; exists: boolean };

export type KimiFileWriteIntent = {
  operationId: string;
  expectedRevision: string | null;
  expectedGeneration: number;
  expectedMissing: boolean;
};

export type KimiFileWriteReceipt = {
  operationId: string;
  path: string;
  contentSha256: string;
  expectedRevision: string | null;
  expectedGeneration: number;
  resultRevision: string;
  generation: number;
};

export type KimiFileWriteResult =
  | { status: "committed"; receipt: KimiFileWriteReceipt; current: boolean }
  | { status: "replayed"; receipt: KimiFileWriteReceipt; current: boolean }
  | { status: "conflict"; error: string }
  | { status: "rejected"; error: string }
  | { status: "unknown"; error: string };

export async function getWorkspaceFileRevision(userId: string, path: string, suppliedSql?: Sql): Promise<KimiFileRevisionSnapshot | null> {
  const clean = safePath(path);
  if (!userId || !clean) return null;
  try {
    const sql = suppliedSql ?? await getSql();
    const [state] = await sql.query<{ generation: number | string }>(
      "select generation from mind_kimi_file_write_state where user_id=$1 and path=$2", [userId, clean],
    );
    const [current] = await sql.query<{ text_copy: string; generation: number | string }>(
      "select text_copy,generation from mind_kimi_file where user_id=$1 and path=$2", [userId, clean],
    );
    return {
      generation: Math.max(Number(state?.generation ?? 0), Number(current?.generation ?? 0)),
      revision: current ? fileRevision(current.text_copy) : null,
      exists: Boolean(current),
    };
  } catch {
    return null;
  }
}

export async function persistWorkspaceFileOperation(
  userId: string,
  path: string,
  text: string,
  intent: KimiFileWriteIntent,
  suppliedSql?: Sql,
): Promise<KimiFileWriteResult> {
  const clean = safePath(path);
  if (!userId || !clean || text.length > 1_000_000
    || !/^[A-Za-z0-9:_-]{1,180}$/.test(intent.operationId)
    || !Number.isSafeInteger(intent.expectedGeneration) || intent.expectedGeneration < 0
    || (intent.expectedMissing !== true && !/^[a-f0-9]{64}$/.test(intent.expectedRevision || ""))) {
    return { status: "rejected", error: "The file write intent is invalid. Nothing was persisted." };
  }
  const contentSha256 = createHash("sha256").update(text, "utf8").digest("hex");
  const resultRevision = fileRevision(text);
  try {
    const sql = suppliedSql ?? await getSql();
    if (!sql.transaction) return { status: "rejected", error: "Atomic file persistence is unavailable. Nothing was persisted." };
    return await sql.transaction(async (tx) => {
      // Reserve the operation ID first. The unique owner+ID key serializes
      // concurrent retries, including attempts that target different paths.
      await tx.query(
        `insert into mind_kimi_file_write_receipt
         (user_id,operation_id,path,content_sha256,expected_revision,expected_generation,status)
         values ($1,$2,$3,$4,$5,$6,'pending') on conflict(user_id,operation_id) do nothing`,
        [userId, intent.operationId, clean, contentSha256, intent.expectedRevision, intent.expectedGeneration],
      );
      const [prior] = await tx.query<{
        path: string; content_sha256: string; expected_revision: string | null; expected_generation: number | string;
        result_revision: string | null; generation: number | string | null; status: string;
      }>(
        "select path,content_sha256,expected_revision,expected_generation,result_revision,generation,status from mind_kimi_file_write_receipt where user_id=$1 and operation_id=$2 for update",
        [userId, intent.operationId],
      );
      if (!prior || prior.path !== clean || prior.content_sha256 !== contentSha256) {
        return { status: "conflict", error: "This operation ID was already used for a different file write. Nothing was changed." } as const;
      }
      if (prior.status === "conflict") {
        return { status: "conflict", error: "This operation was previously rejected. Read the current file and create a new operation ID after review." } as const;
      }
      if (prior.status === "committed") {
        if (prior.result_revision === null || prior.generation === null) {
          return { status: "unknown", error: "The stored operation receipt is incomplete. Reconcile before retrying." } as const;
        }
        const [state] = await tx.query<{ generation: number }>(
          "select generation from mind_kimi_file_write_state where user_id=$1 and path=$2 for update",
          [userId, clean],
        );
        const [current] = await tx.query<{ text_copy: string; generation: number }>(
          "select text_copy,generation from mind_kimi_file where user_id=$1 and path=$2 for update",
          [userId, clean],
        );
        const currentNow = Boolean(state && current && Number(state.generation) === Number(prior.generation)
          && Number(current.generation) === Number(prior.generation) && fileRevision(current.text_copy) === prior.result_revision);
        return {
          status: "replayed",
          current: currentNow,
          receipt: {
            operationId: intent.operationId, path: clean, contentSha256,
            expectedRevision: prior.expected_revision, expectedGeneration: Number(prior.expected_generation),
            resultRevision: prior.result_revision, generation: Number(prior.generation ?? 0),
          },
        } as const;
      }
      if (prior.status !== "pending") {
        return { status: "unknown", error: "The stored operation receipt is not in a recoverable state." } as const;
      }

      await tx.query(
        "insert into mind_kimi_file_write_state(user_id,path,generation,revision) values($1,$2,0,null) on conflict(user_id,path) do nothing",
        [userId, clean],
      );
      const [state] = await tx.query<{ generation: number; revision: string | null }>(
        "select generation,revision from mind_kimi_file_write_state where user_id=$1 and path=$2 for update",
        [userId, clean],
      );
      if (!state) {
        await tx.query("update mind_kimi_file_write_receipt set status='conflict' where user_id=$1 and operation_id=$2 and status='pending'", [userId, intent.operationId]);
        return { status: "conflict", error: "The file revision could not be locked. Create a new operation after inspection." } as const;
      }
      const [current] = await tx.query<{ text_copy: string; generation: number }>(
        "select text_copy,generation from mind_kimi_file where user_id=$1 and path=$2 for update",
        [userId, clean],
      );
      const currentGeneration = Math.max(state.generation, current?.generation ?? 0);
      if (currentGeneration !== intent.expectedGeneration) {
        await tx.query("update mind_kimi_file_write_receipt set status='conflict' where user_id=$1 and operation_id=$2 and status='pending'", [userId, intent.operationId]);
        return { status: "conflict", error: "The account file generation changed after it was reviewed. Read the current file and create a new operation ID." } as const;
      }
      if (intent.expectedMissing && current) {
        await tx.query("update mind_kimi_file_write_receipt set status='conflict' where user_id=$1 and operation_id=$2 and status='pending'", [userId, intent.operationId]);
        return { status: "conflict", error: "The file now exists in account storage. Read and review it before retrying." } as const;
      }
      if (!intent.expectedMissing && current && fileRevision(current.text_copy) !== intent.expectedRevision) {
        await tx.query("update mind_kimi_file_write_receipt set status='conflict' where user_id=$1 and operation_id=$2 and status='pending'", [userId, intent.operationId]);
        return { status: "conflict", error: "The account file changed after it was reviewed. Read the current copy before retrying." } as const;
      }
      if (!intent.expectedMissing && !current && state.generation > 0) {
        await tx.query("update mind_kimi_file_write_receipt set status='conflict' where user_id=$1 and operation_id=$2 and status='pending'", [userId, intent.operationId]);
        return { status: "conflict", error: "The previously stored file is missing. Reconcile account storage before retrying." } as const;
      }
      const generation = Math.max(state.generation, current?.generation ?? 0) + 1;
      await tx.query(
        `insert into mind_kimi_file (user_id,path,text_copy,bytes,generation,updated_at)
         values ($1,$2,$3,$4,$5,now())
         on conflict (user_id,path) do update set text_copy=excluded.text_copy,bytes=excluded.bytes,generation=excluded.generation,updated_at=now()`,
        [userId, clean, text, Buffer.byteLength(text), generation],
      );
      await tx.query(
        "update mind_kimi_file_write_state set generation=$3,revision=$4,updated_at=now() where user_id=$1 and path=$2",
        [userId, clean, generation, resultRevision],
      );
      await tx.query(
        `insert into mind_kimi_runtime (user_id,id,target,version,status,updated_at)
         values ($1,'hosted','account-store','durable','ready',now())
         on conflict (user_id,id) do update set status='ready',target='account-store',updated_at=now()`,
        [userId],
      );
      const finalized = await tx.query<{ operation_id: string }>(
        "update mind_kimi_file_write_receipt set result_revision=$3,generation=$4,status='committed' where user_id=$1 and operation_id=$2 and status='pending' returning operation_id",
        [userId, intent.operationId, resultRevision, generation],
      );
      if (!finalized[0]) throw new Error("The durable file receipt could not be finalized.");
      return {
        status: "committed",
        current: true,
        receipt: {
          operationId: intent.operationId, path: clean, contentSha256,
          expectedRevision: intent.expectedRevision, expectedGeneration: intent.expectedGeneration, resultRevision, generation,
        },
      } as const;
    });
  } catch {
    // The transaction may have committed before its acknowledgement was lost.
    // The same operation ID can safely recover the immutable receipt.
    return { status: "unknown", error: "The account-store outcome is unknown. Reconcile with the original operation ID before retrying." };
  }
}

export async function saveWorkspaceFile(userId: string, path: string, text: string, suppliedSql?: Sql): Promise<boolean> {
  const clean = safePath(path);
  if (!userId || !clean || text.length > 1_000_000) return false;
  try {
    const sql = suppliedSql ?? await getSql();
    if (!sql.transaction) return false;
    await sql.transaction(async (tx) => {
      await tx.query(
        "insert into mind_kimi_file_write_state(user_id,path,generation,revision) values($1,$2,0,null) on conflict(user_id,path) do nothing",
        [userId, clean],
      );
      const [state] = await tx.query<{ generation: number }>(
        "select generation from mind_kimi_file_write_state where user_id=$1 and path=$2 for update", [userId, clean],
      );
      const [current] = await tx.query<{ generation: number }>(
        "select generation from mind_kimi_file where user_id=$1 and path=$2 for update", [userId, clean],
      );
      const generation = Math.max(state?.generation ?? 0, current?.generation ?? 0) + 1;
      await tx.query(
        `insert into mind_kimi_file (user_id,path,text_copy,bytes,generation,updated_at)
         values ($1,$2,$3,$4,$5,now())
         on conflict (user_id,path) do update set text_copy=excluded.text_copy,bytes=excluded.bytes,generation=excluded.generation,updated_at=now()`,
        [userId, clean, text, Buffer.byteLength(text), generation],
      );
      await tx.query(
        "update mind_kimi_file_write_state set generation=$3,revision=$4,updated_at=now() where user_id=$1 and path=$2",
        [userId, clean, generation, fileRevision(text)],
      );
      await tx.query(
        `insert into mind_kimi_runtime (user_id,id,target,version,status,updated_at)
         values ($1,'hosted','account-store','durable','ready',now())
         on conflict (user_id,id) do update set status='ready',target='account-store',updated_at=now()`,
        [userId],
      );
    });
    return true;
  } catch {
    return false;
  }
}

export async function forgetWorkspaceFile(userId: string, path: string, suppliedSql?: Sql): Promise<boolean> {
  const clean = safePath(path);
  if (!userId || !clean) return false;
  try {
    const sql = suppliedSql ?? await getSql();
    if (!sql.transaction) return false;
    return await sql.transaction(async (tx) => {
      await tx.query(
        "insert into mind_kimi_file_write_state(user_id,path,generation,revision) values($1,$2,0,null) on conflict(user_id,path) do nothing",
        [userId, clean],
      );
      const [state] = await tx.query<{ generation: number }>(
        "select generation from mind_kimi_file_write_state where user_id=$1 and path=$2 for update", [userId, clean],
      );
      const [current] = await tx.query<{ generation: number }>(
        "select generation from mind_kimi_file where user_id=$1 and path=$2 for update", [userId, clean],
      );
      if (!current) return false;
      await tx.query("delete from mind_kimi_file where user_id=$1 and path=$2", [userId, clean]);
      await tx.query(
        "update mind_kimi_file_write_state set generation=$3,revision=null,updated_at=now() where user_id=$1 and path=$2",
        [userId, clean, Math.max(state?.generation ?? 0, current.generation ?? 0) + 1],
      );
      return true;
    });
  } catch {
    return false;
  }
}

export async function renameWorkspaceFile(userId: string, from: string, to: string, suppliedSql?: Sql): Promise<boolean> {
  const source = safePath(from);
  const dest = safePath(to);
  if (!userId || !source || !dest || source === dest) return false;
  try {
    const sql = suppliedSql ?? await getSql();
    if (!sql.transaction) return false;
    return await sql.transaction(async (tx) => {
      const states = new Map<string, number>();
      for (const path of [...new Set([source, dest])].sort()) {
        await tx.query(
          "insert into mind_kimi_file_write_state(user_id,path,generation,revision) values($1,$2,0,null) on conflict(user_id,path) do nothing",
          [userId, path],
        );
        const [state] = await tx.query<{ generation: number }>(
          "select generation from mind_kimi_file_write_state where user_id=$1 and path=$2 for update", [userId, path],
        );
        states.set(path, Number(state?.generation ?? 0));
      }
      const [current] = await tx.query<{ text_copy: string; generation: number }>(
        "select text_copy,generation from mind_kimi_file where user_id=$1 and path=$2 for update", [userId, source],
      );
      if (!current) return false;
      const destinationGeneration = Math.max(states.get(dest) ?? 0, current.generation ?? 0) + 1;
      const changed = await tx.query(
        "update mind_kimi_file set path=$3,generation=$4,updated_at=now() where user_id=$1 and path=$2 returning path",
        [userId, source, dest, destinationGeneration],
      );
      if (changed.length !== 1) return false;
      await tx.query(
        "update mind_kimi_file_write_state set generation=$3,revision=null,updated_at=now() where user_id=$1 and path=$2",
        [userId, source, Math.max(states.get(source) ?? 0, Number(current.generation ?? 0)) + 1],
      );
      await tx.query(
        "update mind_kimi_file_write_state set generation=$3,revision=$4,updated_at=now() where user_id=$1 and path=$2",
        [userId, dest, destinationGeneration, fileRevision(current.text_copy)],
      );
      return true;
    });
  } catch {
    return false;
  }
}

export type WorkspaceRestoreResult = { ok: boolean; restored: string[]; missing: string[]; preserved: string[]; conflicts: string[]; snapshot?: string; error?: string };
/** Explicit recovery only: existing disk content is never overwritten. */
export async function restoreWorkspaceFilesDetailed(userId: string, root: string, suppliedSql?: Sql, applyMissing = true, expectedSnapshot?: string): Promise<WorkspaceRestoreResult> {
  const result: WorkspaceRestoreResult = { ok: true, restored: [], missing: [], preserved: [], conflicts: [] };
  if (!userId) return { ...result, ok: false, error: "Sign in is required." };
  try {
    const sql = suppliedSql ?? await getSql();
    const rows = await sql.query<{ path: string; text_copy: string }>("select path, text_copy from mind_kimi_file where user_id = $1", [userId]);
    result.snapshot = createHash("sha256").update(JSON.stringify(rows.map((row) => [row.path, row.text_copy]).sort((a, b) => a[0].localeCompare(b[0])))).digest("hex");
    if (applyMissing && expectedSnapshot !== undefined && expectedSnapshot !== result.snapshot) return { ...result, ok: false, error: "Account storage changed after review. Review recovery again before restoring." };
    for (const row of rows) {
      const clean = safePath(row.path);
      if (!clean || typeof row.text_copy !== "string") continue;
      const target = workspaceRecoveryTarget(root, clean);
      if (!target) { result.conflicts.push(clean); continue; }
      const current = lstatSync(target, { throwIfNoEntry: false });
      if (current) {
        result.preserved.push(clean);
        if (!current.isFile() || readFileSync(target, "utf8") !== row.text_copy) result.conflicts.push(clean);
        continue;
      }
      result.missing.push(clean);
      if (!applyMissing) continue;
      if (restoreMissingWorkspaceFile(root, clean, row.text_copy)) result.restored.push(clean);
      else result.conflicts.push(clean);
    }
    return result;
  } catch { return { ...result, ok: false, error: "Account recovery did not complete. Existing disk files were preserved. Review the reported partial result." }; }
}

export async function restoreWorkspaceFiles(userId: string, root: string, suppliedSql?: Sql): Promise<number> {
  if (!userId) return 0;
  try {
    const sql = suppliedSql ?? await getSql();
    const rows = await sql.query<{ path: string; text_copy: string }>("select path, text_copy from mind_kimi_file where user_id = $1", [userId]);
    let count = 0;
    for (const row of rows) {
      const clean = safePath(row.path);
      if (!clean || typeof row.text_copy !== "string") continue;
      if (restoreMissingWorkspaceFile(root, clean, row.text_copy)) count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}
