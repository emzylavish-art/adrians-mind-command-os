import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileRevision } from "../file-revision.ts";
import type { KimiFileRevisionSnapshot, KimiFileWriteIntent, KimiFileWriteResult } from "../persist.ts";

export type CodingToolReceipt = {
  method: string;
  path?: string;
  status: "succeeded" | "denied" | "failed" | "written_locally" | "replayed" | "unknown";
  detail?: string;
  operationId?: string;
  generation?: number;
  replayed?: boolean;
  localMaterialized?: boolean;
  durable?: boolean;
  truncated?: boolean;
};

export type CodingFileChange = { path: string; before: string; after: string; beforeExists: boolean };
export type CodingFileResult = { ok: boolean; result?: Record<string, unknown>; error?: string; receipt: CodingToolReceipt; change?: CodingFileChange; readRevision?: KimiFileRevisionSnapshot };

function safeTarget(cwd: string, requested: unknown): string | null {
  if (typeof requested !== "string" || !requested.trim() || requested.includes("\0")) return null;
  const root = resolve(cwd);
  const target = resolve(root, requested);
  const path = relative(root, target).replaceAll("\\", "/");
  if (!path || path.startsWith("../") || path === ".." || path.split("/").includes(".git") || /(^|\/)\.env($|\.)|(^|\/)credentials?\.(json|txt|pem)$/i.test(path)) return null;
  // Resolve an existing ancestor before allowing a new file; an in-workspace link is not permission to another destination.
  try {
    const canonicalRoot = realpathSync(root);
    let ancestor = target;
    while (!lstatSync(ancestor, { throwIfNoEntry: false })) {
      const parent = dirname(ancestor);
      if (parent === ancestor) return null;
      ancestor = parent;
    }
    const canonicalTarget = resolve(realpathSync(ancestor), relative(ancestor, target));
    const canonicalPath = relative(canonicalRoot, canonicalTarget).replaceAll("\\", "/");
    if (!canonicalPath || canonicalPath === ".." || canonicalPath.startsWith("../") || canonicalPath.split("/").includes(".git") || /(^|\/)\.env($|\.)|(^|\/)credentials?\.(json|txt|pem)$/i.test(canonicalPath)) return null;
    return canonicalTarget;
  } catch { return null; }
}

/** Complete bounded content for change review; missing, unreadable and empty are different outcomes. */
export function readCodingFileSnapshot(cwd: string, path: string): { ok: true; path: string; exists: boolean; content: string } | { ok: false; error: string } {
  const target = safeTarget(cwd, path);
  if (!target) return { ok: false, error: "The observed path is outside this workspace or is secret." };
  try {
    const info = statSync(target, { throwIfNoEntry: false });
    if (!info) return { ok: true, path, exists: false, content: "" };
    if (!info.isFile() || info.size > 1_000_000) return { ok: false, error: "The observed file exceeds the complete review limit or is not a regular file." };
    return { ok: true, path, exists: true, content: readFileSync(target, "utf8") };
  } catch { return { ok: false, error: "The observed file could not be read. Its change was not assumed." }; }
}

function safeRelativePath(cwd: string, target: string | null): string | undefined {
  if (!target) return undefined;
  try {
    return relative(realpathSync(resolve(cwd)), target).split(sep).join("/");
  } catch {
    return undefined;
  }
}

export function codingFilePathKey(cwd: string, path: unknown): string | null {
  const target = safeTarget(cwd, path);
  const relativePath = safeRelativePath(cwd, target);
  return relativePath ? relativePath.replaceAll("\\", "/") : null;
}

export async function codingFileRequest(input: {
  method: "fs/read_text_file" | "fs/write_text_file";
  cwd: string;
  ownerId: string;
  operationId: string;
  expectedGeneration?: number;
  allowWrite: boolean;
  params: Record<string, unknown>;
  getRevision?: (ownerId: string, path: string) => Promise<KimiFileRevisionSnapshot | null>;
  persist: (ownerId: string, path: string, content: string, intent: KimiFileWriteIntent) => Promise<KimiFileWriteResult>;
}): Promise<CodingFileResult> {
  const { method, params } = input;
  const target = safeTarget(input.cwd, params.path);
  const receiptPath = safeRelativePath(input.cwd, target);
  const receipt: CodingToolReceipt = { method, path: receiptPath, status: "failed", operationId: input.operationId };
  const fail = (error: string, status: CodingToolReceipt["status"] = "failed", durable?: boolean, generation?: number, localMaterialized?: boolean): CodingFileResult => ({
    ok: false, error, receipt: { ...receipt, status, ...(durable !== undefined ? { durable } : {}), ...(generation !== undefined ? { generation } : {}), ...(localMaterialized !== undefined ? { localMaterialized } : {}), ...(status === "replayed" ? { replayed: true } : {}), detail: error },
  });
  if (!target || !receiptPath) return fail("That path is outside the coding workspace or is secret. No file operation was performed.", "denied");
  if (!/^[A-Za-z0-9:_-]{1,180}$/.test(input.operationId)) return fail("The file operation ID is invalid. Nothing was written.", "denied");
  try {
    if (method === "fs/read_text_file") {
      const revision = await input.getRevision?.(input.ownerId, receiptPath! ) ?? undefined;
      const info = statSync(target, { throwIfNoEntry: false });
      if (!info?.isFile()) return { ...fail("File not found. This is different from an existing empty file."), ...(revision ? { readRevision: revision } : {}) };
      if (info.size > 1_000_000) return { ...fail("The file exceeds the supported read size. Use a bounded file reader."), ...(revision ? { readRevision: revision } : {}) };
      const content = readFileSync(target, "utf8");
      if (revision && !revision.exists && revision.generation > 0) {
        return { ...fail("The local file has no current account-store copy at this generation. Reconcile the deletion or rename before reading or editing it."), readRevision: revision };
      }
      if (revision?.exists && revision.revision !== fileRevision(content)) {
        return { ...fail("The local file differs from the durable account revision. Reconcile the workspace before reading or editing it."), readRevision: revision };
      }
      const all = content.split("\n");
      const line = typeof params.line === "number" && Number.isFinite(params.line) ? Math.max(0, Math.floor(params.line)) : 0;
      const limit = typeof params.limit === "number" && Number.isFinite(params.limit) ? Math.max(0, Math.floor(params.limit)) : all.length;
      const selected = all.slice(line, line + limit).join("\n");
      const offset = typeof params.offset === "number" && Number.isFinite(params.offset) ? Math.max(0, Math.floor(params.offset)) : 0;
      const excerpt = selected.slice(offset, offset + 20_000);
      const truncated = selected.length > excerpt.length || line > 0 || line + limit < all.length;
      const continuation = offset + excerpt.length < selected.length ? { line, limit, offset: offset + excerpt.length, unit: "characters" } : null;
      return { ok: true, result: { content: excerpt, exists: true, truncated, totalLines: all.length, startLine: line, returnedCharacters: excerpt.length, selectedCharacters: selected.length, ...(offset || continuation ? { startCharacter: offset, continuation } : {}) }, receipt: { ...receipt, status: "succeeded", truncated }, ...(revision ? { readRevision: revision } : {}) };
    }
    if (!input.allowWrite) return fail("File writes require an acknowledged Run mode. Nothing was written.", "denied");
    if (typeof params.content !== "string" || params.content.length > 1_000_000) return fail("Write content is missing or exceeds 1,000,000 characters. Nothing was written.", "denied");
    const previous = statSync(target, { throwIfNoEntry: false });
    if (previous && (!previous.isFile() || previous.size > 1_000_000)) return fail("The existing file cannot be captured within the supported review limit. Nothing was written.", "denied");
    const before = previous ? readFileSync(target, "utf8") : "";
    const discovered = input.expectedGeneration === undefined && !previous
      ? await input.getRevision?.(input.ownerId, receiptPath!)
      : null;
    const expectedGeneration = input.expectedGeneration ?? (discovered ? (!discovered.exists ? discovered.generation : undefined) : (!previous ? 0 : undefined));
    if (expectedGeneration === undefined || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0) {
      return fail("Read the current file before writing so its account generation can be fenced. No file was written.", "denied");
    }
    const intent: KimiFileWriteIntent = {
      operationId: input.operationId,
      expectedRevision: previous ? fileRevision(before) : null,
      expectedGeneration,
      expectedMissing: !previous,
    };
    let persisted: KimiFileWriteResult;
    try { persisted = await input.persist(input.ownerId, receipt.path!, params.content, intent); }
    catch {
      return fail("The account-store outcome is unknown. Reconcile with this operation ID before retrying.", "unknown");
    }
    if (persisted.status === "conflict" || persisted.status === "rejected") return fail(persisted.error, "failed", false);
    if (persisted.status === "unknown") return fail(persisted.error, "unknown");
    const generation = persisted.receipt.generation;
    const currentDisk = readCodingFileSnapshot(input.cwd, receipt.path!);
    const diskMatchesBefore = currentDisk.ok && currentDisk.exists === Boolean(previous) && currentDisk.content === before;
    const diskMatchesAfter = currentDisk.ok && currentDisk.exists && currentDisk.content === params.content;
    if (persisted.status === "replayed" && !persisted.current) {
      return fail("The original operation committed, but a newer account revision now exists. The historical receipt was preserved and no file was rewritten.", "replayed", true, generation, false);
    }
    if (persisted.status === "replayed" && diskMatchesAfter) {
      return {
        ok: true,
        result: { written: false, replayed: true, durable: true, localMaterialized: true, operationId: input.operationId, generation, revision: persisted.receipt.resultRevision },
        receipt: { ...receipt, status: "replayed", replayed: true, localMaterialized: true, durable: true, generation, detail: "The original operation was already committed. The existing local bytes already match; no rewrite occurred." },
      };
    }
    if (persisted.status === "replayed" && persisted.receipt.expectedRevision !== intent.expectedRevision) {
      return fail("The original operation was already committed, but the local file no longer matches its original precondition. No replay write was performed.", "replayed", true, generation, false);
    }
    if (!diskMatchesBefore) {
      const detail = persisted.status === "replayed" && !persisted.current
        ? "The original write committed historically, but a newer account revision exists. The local file was preserved; no replay write occurred."
        : "The account copy committed, but the local file changed after review. The newer local bytes were preserved; reconcile before continuing.";
      return {
        ok: false,
        error: detail,
        receipt: { ...receipt, status: persisted.status === "replayed" ? "replayed" : "succeeded", replayed: persisted.status === "replayed", durable: true, generation, detail },
      };
    }
    try {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, params.content);
      if (readFileSync(target, "utf8") !== params.content) {
        return fail("The account copy committed, but local materialization could not be verified. Restore from account storage before retrying.", "failed", true, generation);
      }
    } catch {
      return fail("The account copy committed, but the local file could not be materialized. Restore from account storage before retrying.", "failed", true, generation);
    }
    const change: CodingFileChange = { path: receipt.path!, before, after: params.content, beforeExists: Boolean(previous) };
    const replayed = persisted.status === "replayed";
    return {
      ok: true,
      result: { written: !replayed, ...(replayed ? { replayed: true } : {}), verified: true, durable: true, operationId: input.operationId, generation, revision: persisted.receipt.resultRevision },
      receipt: { ...receipt, status: replayed ? "replayed" : "succeeded", replayed, localMaterialized: true, durable: true, generation, detail: replayed ? "Original durable receipt recovered; safe local materialization completed." : "Account write and local materialization verified." },
      ...(replayed ? {} : { change }),
    };
  } catch {
    return fail("The file operation could not be verified. Inspect account storage and the local file before retrying.", "unknown");
  }
}
