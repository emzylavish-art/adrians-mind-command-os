import type { Sql } from "../../db.ts";
import { fileRevision } from "./file-revision.ts";
import { accountFilePath } from "./account-workspace.ts";
export type FileReconciliation = { action: "rename" | "delete"; path: string; to?: string; expectedRevision: string };

async function lockFileStates(tx: Sql, owner: string, paths: string[]) {
  const states = new Map<string, number>();
  for (const path of [...new Set(paths)].sort()) {
    await tx.query(
      "insert into mind_kimi_file_write_state(user_id,path,generation,revision) values($1,$2,0,null) on conflict(user_id,path) do nothing",
      [owner, path],
    );
    const [row] = await tx.query<{ generation: number | string }>(
      "select generation from mind_kimi_file_write_state where user_id=$1 and path=$2 for update", [owner, path],
    );
    states.set(path, Number(row?.generation ?? 0));
  }
  return states;
}

async function setFileState(tx: Sql, owner: string, path: string, generation: number, revision: string | null) {
  await tx.query(
    "update mind_kimi_file_write_state set generation=$3,revision=$4,updated_at=now() where user_id=$1 and path=$2",
    [owner, path, generation, revision],
  );
}
/** Reconcile only the already-reviewed revision, never a newly changed account copy. */
export async function reconcileStoredMutation(sql: Sql, owner: string, input: FileReconciliation, diskMatches: () => boolean): Promise<{ ok: boolean; error?: string }> {
  if (!sql.transaction) return { ok: false, error: "Atomic account storage is unavailable." };
  const path = accountFilePath(input.path);
  const to = input.action === "rename" ? accountFilePath(input.to) : null;
  if (!path || (input.action === "rename" && !to) || !/^[a-f0-9]{64}$/.test(input.expectedRevision)) return { ok: false, error: "Invalid reviewed reconciliation." };
  if (input.action === "rename" && to === path) return { ok: false, error: "Choose a different destination." };
  return sql.transaction(async (tx) => {
    const states = await lockFileStates(tx, owner, input.action === "rename" ? [path, to!] : [path]);
    const [source] = await tx.query<{ text_copy: string; generation: number | string }>(
      "select text_copy,generation from mind_kimi_file where user_id=$1 and path=$2 for update", [owner, path],
    );
    if (!diskMatches()) return { ok: false, error: "The disk copy changed. Review both copies before reconciling." };
    if (source && fileRevision(source.text_copy) !== input.expectedRevision) return { ok: false, error: "The account copy changed. It was preserved for a fresh review." };
    if (input.action === "delete") {
      if (source) {
        await tx.query("delete from mind_kimi_file where user_id=$1 and path=$2", [owner, path]);
        await setFileState(tx, owner, path, Math.max(states.get(path) ?? 0, Number(source.generation ?? 0)) + 1, null);
      }
      return { ok: true };
    }
    const [destination] = await tx.query<{ text_copy: string }>("select text_copy from mind_kimi_file where user_id=$1 and path=$2 for update", [owner, to]);
    if (!source) return destination && fileRevision(destination.text_copy) === input.expectedRevision ? { ok: true } : { ok: false, error: "The account destination does not match the reviewed rename." };
    if (destination) return { ok: false, error: "The destination already exists in account storage. Both copies were preserved." };
    const sourceGeneration = Math.max(states.get(path) ?? 0, Number(source.generation ?? 0)) + 1;
    const destinationGeneration = Math.max(states.get(to!) ?? 0, Number(source.generation ?? 0)) + 1;
    try {
      await tx.query("update mind_kimi_file set path=$3,generation=$4,updated_at=now() where user_id=$1 and path=$2", [owner, path, to, destinationGeneration]);
      await setFileState(tx, owner, path, sourceGeneration, null);
      await setFileState(tx, owner, to!, destinationGeneration, fileRevision(source.text_copy));
      return { ok: true };
    } catch (error) {
      if ((error as { code?: string })?.code === "23505") return { ok: false, error: "The destination was created concurrently. Review it before reconciling." };
      throw error;
    }
  });
}
