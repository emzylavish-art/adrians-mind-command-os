import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

const SECRET = /(^|\/)\.env($|\.)|(^|\/)credentials?\.(json|txt|pem)$/i;

/** Preview and automatic recovery share a no-link destination policy. */
export function workspaceRecoveryTarget(root: string, path: string, createParents = false): string | null {
  if (!path || path.includes("\0") || isAbsolute(path) || path.includes("\\")) return null;
  const parts = path.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git") || SECRET.test(path)) return null;
  try {
    const base = realpathSync(root);
    if (!lstatSync(base).isDirectory()) return null;
    const target = resolve(base, ...parts);
    const within = relative(base, target);
    if (!within || isAbsolute(within) || within === ".." || within.startsWith(".." + sep)) return null;
    let current = base;
    for (let index = 0; index < parts.length; index++) {
      current = resolve(current, parts[index]);
      let info = lstatSync(current, { throwIfNoEntry: false });
      if (!info && createParents && index < parts.length - 1) {
        try { mkdirSync(current); } catch (error) { if ((error as { code?: string }).code !== "EEXIST") throw error; }
        info = lstatSync(current, { throwIfNoEntry: false });
        if (!info) return null;
      }
      if (info?.isSymbolicLink() || (info && index < parts.length - 1 && !info.isDirectory())) return null;
      if (!info && !createParents) return target;
    }
    return target;
  } catch { return null; }
}

/** Restore only absent files, never a linked destination or a newer local copy. */
export function restoreMissingWorkspaceFile(root: string, path: string, content: string): boolean {
  const target = workspaceRecoveryTarget(root, path, true);
  if (!target || lstatSync(target, { throwIfNoEntry: false })) return false;
  try { writeFileSync(target, content, { flag: "wx" }); return true; }
  catch (error) { if ((error as { code?: string }).code === "EEXIST") return false; throw error; }
}
