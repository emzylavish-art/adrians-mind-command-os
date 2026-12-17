import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localDataPath } from "../local-data.ts";

let directory = localDataPath("mind-halt");

export function setHaltDirectory(next: string) {
  directory = next;
}

function fileFor(userId: string) {
  return join(directory, `${createHash("sha256").update(userId).digest("hex")}.json`);
}

function isSymlink(file: string): boolean {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Opaque revision also exists for corrupt files, allowing explicit owner repair without a stale resume. */
export function haltFileRevision(userId: string): string {
  const file = fileFor(userId);
  if (isSymlink(file)) throw new Error("Refusing to read emergency stop state through a symbolic link.");
  try { return createHash("sha256").update(readFileSync(file)).digest("hex"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing"; throw error; }
}

export function readHaltFile(userId: string): { halted: boolean; ownerId: string | null } {
  const file = fileFor(userId);
  if (isSymlink(file)) throw new Error("Refusing to read emergency stop state through a symbolic link.");
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { halted?: boolean; ownerId?: string };
    if (parsed?.ownerId !== userId || typeof parsed.halted !== "boolean") {
      throw new Error("Unreadable emergency stop state.");
    }
    return { halted: parsed.halted, ownerId: userId };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { halted: false, ownerId: null };
    throw error;
  }
}

export function writeHaltFile(userId: string, halted: boolean) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const target = fileFor(userId);
  if (isSymlink(target)) throw new Error("Refusing to write emergency stop state through a symbolic link.");
  const temporary = target + "." + randomUUID() + ".tmp";
  let changes: unknown[] = [];
  try { const previous = JSON.parse(readFileSync(target, "utf8")); if (previous.ownerId === userId && Array.isArray(previous.changes)) changes = previous.changes.slice(-49); } catch { /* Explicit owner repair preserves an unknown prior state. */ }
  try {
    writeFileSync(temporary, JSON.stringify({ halted, ownerId: userId, changes: [...changes, { id: randomUUID(), at: new Date().toISOString(), halted }] }), { mode: 0o600, flag: "wx" });
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}
