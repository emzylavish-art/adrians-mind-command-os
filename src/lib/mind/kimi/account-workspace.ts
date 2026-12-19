import type { Sql } from "../../db.ts";
import { isShareId } from "../app-location.ts";
import { fileRevision, reviewedFileMatches } from "./file-revision.ts";

export const machineRequired = "Connect your paired PC for this operation. The shared server has no isolated coding process for this account.";

export function accountFilePath(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 1000 || input.includes("\0")) return null;
  const path = input.replaceAll("\\", "/");
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) return null;
  if (/(^|\/)\.env($|\.)|(^|\/)credentials?\.(json|txt|pem)$/i.test(path)) return null;
  return path;
}
function response(body: object, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

async function lockGlobalFileStates(tx: Sql, owner: string, paths: string[]): Promise<Map<string, number>> {
  const states = new Map<string, number>();
  for (const path of [...new Set(paths)].sort()) {
    await tx.query(
      "insert into mind_kimi_file_write_state(user_id,path,generation,revision) values($1,$2,0,null) on conflict(user_id,path) do nothing",
      [owner, path],
    );
    const [row] = await tx.query<{ generation: number | string }>(
      "select generation from mind_kimi_file_write_state where user_id=$1 and path=$2 for update",
      [owner, path],
    );
    states.set(path, Number(row?.generation ?? 0));
  }
  return states;
}

async function updateGlobalFileState(tx: Sql, owner: string, path: string, generation: number, revision: string | null) {
  await tx.query(
    "update mind_kimi_file_write_state set generation=$3,revision=$4,updated_at=now() where user_id=$1 and path=$2",
    [owner, path, generation, revision],
  );
}

export type AccountFileRequest = {
  operation?: unknown; path?: unknown; content?: unknown; query?: unknown; to?: unknown;
  confirm?: unknown; expectedMissing?: unknown; expectedContent?: unknown; expectedRevision?: unknown;
  cursor?: unknown; directory?: unknown; projectId?: unknown;
};

export function validAccountProject(value: unknown): value is string {
  return typeof value === "string" && isShareId(value);
}

/** The committed owner snapshot is authoritative for project membership.
 * Lock it during scoped file operations so a concurrent archive/deletion
 * cannot race an authorized write. Never infer a scope from a file name. */
export async function accountProjectAvailable(sql: Sql, owner: string, projectId: string, lock = false): Promise<boolean> {
  const [row] = await sql.query<{ payload: unknown }>(
    "select payload from mind_snapshot where user_id=$1" + (lock ? " for share" : ""), [owner]);
  try {
    const payload = (typeof row?.payload === "string" ? JSON.parse(row.payload) : row?.payload) as { projects?: unknown } | null;
    return Array.isArray(payload?.projects) && payload.projects.some((project: unknown) => {
      if (!project || typeof project !== "object") return false;
      const record = project as Record<string, unknown>;
      return record.id === projectId && record.archived !== true && record.lifecycle !== "archived";
    });
  } catch { return false; }
}

export async function accountFileOperation(sql: Sql, owner: string, body: AccountFileRequest): Promise<Response> {
  if (body.projectId == null) return scopedFileOperation(sql, owner, body, null, false);
  if (!validAccountProject(body.projectId)) return response({ ok: false, error: "Invalid Work project." }, 400);
  const projectId = body.projectId;
  if (!sql.transaction) return response({ ok: false, error: "Project storage is unavailable." }, 503);
  try {
    return await sql.transaction(async (tx) => {
      if (!await accountProjectAvailable(tx, owner, projectId, true)) return response({ ok: false, error: "This Work project is unavailable for the current account." }, 404);
      const result = await scopedFileOperation(tx, owner, body, projectId, true);
      result.headers.set("X-Mind-Project", projectId);
      return result;
    });
  } catch (error) {
    if ((error as { code?: string })?.code === "23505") return response({ ok: false, error: "The destination file already exists." }, 409);
    throw error;
  }
}

async function scopedFileOperation(sql: Sql, owner: string, body: AccountFileRequest, projectId: string | null, locked: boolean): Promise<Response> {
  const table = projectId === null ? "mind_kimi_file" : "mind_kimi_project_file";
  const scope = projectId === null ? [owner] : [owner, projectId];
  const whereScope = projectId === null ? "user_id=$1" : "user_id=$1 and project_id=$2";
  const param = (offset: number) => "$" + (scope.length + offset);
  const pathWhere = whereScope + " and path=" + param(1);
  const mutate = <T>(fn: (tx: Sql) => Promise<T>): Promise<T> => locked ? fn(sql) : sql.transaction!(fn);
  const operation = body.operation;
  if (operation === "list" || operation === "search") {
    const search = operation === "search";
    const query = typeof body.query === "string" ? body.query.slice(0, 200) : "";
    if (search && !query) return response({ ok: false, error: "Enter a search term." }, 400);
    const cursor = typeof body.cursor === "string" ? accountFilePath(body.cursor) : "";
    const directory = typeof body.directory === "string" && body.directory ? accountFilePath(body.directory.replace(/\/$/, "")) : "";
    if (cursor === null || directory === null) return response({ ok: false, error: "Invalid file page or directory." }, 400);
    const limit = search ? 100 : 200;
    const q = param(1), dir = param(2);
    const where = `${whereScope} and (${q}='' or strpos(lower(path), lower(${q}))>0 or strpos(lower(text_copy),lower(${q}))>0) and (${dir}='' or starts_with(path,${dir}))`;
    const params = [...scope, search ? query : "", directory ? directory + "/" : ""];
    const rows = await sql.query<{ path: string; bytes: number }>(`select path,bytes from ${table} where ${where} and path>${param(3)} order by path limit ${param(4)}`, [...params, cursor, limit + 1]);
    const [{ total }] = await sql.query<{ total: number }>(`select count(*)::int as total from ${table} where ${where}`, params);
    const page = rows.slice(0, limit);
    const visible = page.filter((row) => accountFilePath(row.path));
    const nextCursor = rows.length > limit ? page.at(-1)?.path : undefined;
    const result = { ...(search ? { matches: visible } : { files: visible }), total, truncated: Boolean(nextCursor), nextCursor, directory: directory || "" };
    return response({ ok: true, ...result, result });
  }
  if (!["read", "write", "rename", "delete"].includes(String(operation))) return response({ ok: false, error: machineRequired }, 409);
  const path = accountFilePath(body.path);
  if (!path) return response({ ok: false, error: "Choose a file inside your workspace." }, 400);
  const missing = () => response({ ok: false, error: "File was not found in your workspace." }, 404);
  const conflict = () => response({ ok: false, code: "revision_conflict", error: "The file changed or its reviewed revision is missing. Read the current copy and review the action again." }, 409);
  if (operation === "read") {
    const [row] = await sql.query<{ text_copy: string; generation?: number | string }>(
      `select text_copy${projectId === null ? ",generation" : ""} from ${table} where ${pathWhere}`, [...scope, path],
    );
    if (!row) return missing();
    const result = {
      path, content: row.text_copy, revision: fileRevision(row.text_copy),
      ...(projectId === null ? { generation: Number(row.generation ?? 0) } : {}),
    };
    return response({ ok: true, ...result, result });
  }
  if (!locked && !sql.transaction) return response({ ok: false, error: "Account storage is unavailable." }, 503);
  if (operation === "write") {
    const content = body.content;
    if (typeof content !== "string" || content.length > 1_000_000) return response({ ok: false, error: "Enter up to 1,000,000 characters." }, 400);
    if (body.expectedMissing !== true && typeof body.expectedContent !== "string" && typeof body.expectedRevision !== "string") return conflict();
    return mutate(async (tx) => {
      const states = projectId === null ? await lockGlobalFileStates(tx, owner, [path]) : null;
      const stateGeneration = states?.get(path) ?? 0;
      if (body.expectedMissing === true) {
        const generation = stateGeneration + 1;
        const columns = projectId === null ? "user_id,path,text_copy,bytes,generation" : "user_id,project_id,path,text_copy,bytes";
        const values = projectId === null
          ? [...scope, path, content, Buffer.byteLength(content), generation]
          : [...scope, path, content, Buffer.byteLength(content)];
        const inserted = await tx.query(
          `insert into ${table} (${columns}) values (${values.map((_, i) => "$" + (i + 1)).join(",")}) on conflict do nothing returning path`,
          values,
        );
        if (!inserted.length) return conflict();
        if (projectId === null) await updateGlobalFileState(tx, owner, path, generation, fileRevision(content));
        const result = { path, before: "", after: content, revision: fileRevision(content), ...(projectId === null ? { generation } : {}) };
        return response({ ok: true, ...result, result });
      }
      const [current] = await tx.query<{ text_copy: string; generation?: number | string }>(
        `select text_copy${projectId === null ? ",generation" : ""} from ${table} where ${pathWhere} for update`, [...scope, path],
      );
      if (!current || !reviewedFileMatches(current.text_copy, body)) return conflict();
      const generation = projectId === null ? Math.max(stateGeneration, Number(current.generation ?? 0)) + 1 : undefined;
      if (projectId === null) {
        await tx.query(
          `update ${table} set text_copy=${param(2)},bytes=${param(3)},generation=${param(4)},updated_at=now() where ${pathWhere}`,
          [...scope, path, content, Buffer.byteLength(content), generation],
        );
        await updateGlobalFileState(tx, owner, path, generation!, fileRevision(content));
      } else {
        await tx.query(`update ${table} set text_copy=${param(2)},bytes=${param(3)},updated_at=now() where ${pathWhere}`, [...scope, path, content, Buffer.byteLength(content)]);
      }
      const result = { path, before: current.text_copy, after: content, revision: fileRevision(content), ...(generation !== undefined ? { generation } : {}) };
      return response({ ok: true, ...result, result });
    });
  }
  if (body.confirm !== true) return response({ ok: false, error: "Confirm the file change." }, 400);
  const to = operation === "rename" ? accountFilePath(body.to) : null;
  if (operation === "rename" && (!to || to === path)) return response({ ok: false, error: "Choose a different destination inside your workspace." }, 400);
  try {
    return await mutate(async (tx) => {
      const states = projectId === null ? await lockGlobalFileStates(tx, owner, operation === "rename" ? [path, to!] : [path]) : null;
      const [current] = await tx.query<{ text_copy: string; generation?: number | string }>(
        `select text_copy${projectId === null ? ",generation" : ""} from ${table} where ${pathWhere} for update`, [...scope, path],
      );
      if (!current) return missing();
      if (typeof body.expectedRevision !== "string" || !reviewedFileMatches(current.text_copy, body)) return conflict();
      if (operation === "rename") {
        const sourceGeneration = states ? Math.max(states.get(path) ?? 0, Number(current.generation ?? 0)) + 1 : undefined;
        const destinationGeneration = states
          ? Math.max(states.get(to!) ?? 0, Number(current.generation ?? 0)) + 1
          : undefined;
        if (projectId === null) {
          await tx.query(
            `update ${table} set path=${param(2)},generation=${param(3)},updated_at=now() where ${pathWhere}`,
            [...scope, path, to, destinationGeneration],
          );
          await updateGlobalFileState(tx, owner, path, sourceGeneration!, null);
          await updateGlobalFileState(tx, owner, to!, destinationGeneration!, fileRevision(current.text_copy));
        } else {
          await tx.query(`update ${table} set path=${param(2)},updated_at=now() where ${pathWhere}`, [...scope, path, to]);
        }
        return response({ ok: true, path, to, revision: fileRevision(current.text_copy), ...(destinationGeneration !== undefined ? { generation: destinationGeneration } : {}) });
      }
      await tx.query(`delete from ${table} where ${pathWhere}`, [...scope, path]);
      if (states) await updateGlobalFileState(tx, owner, path, (states.get(path) ?? 0) + 1, null);
      return response({ ok: true, path });
    });
  } catch (error) {
    if (!locked && (error as { code?: string })?.code === "23505") return response({ ok: false, error: "The destination file already exists." }, 409);
    throw error;
  }
}
