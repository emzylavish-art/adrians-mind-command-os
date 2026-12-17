/**
 * Server-only file-backed Imagine rate-limit store (multi-process on one host).
 *
 * Multi-host / edge: keep `ImagineRateLimitStore` pluggable. A Redis (or similar)
 * implementation belongs to infra/integration — this lane will call
 * `setImagineRateLimitStore(...)` once that backend exists. Until then, file + memory
 * only protect a single machine.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, lstatSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ImagineRateLimitStore } from "./harden.ts";

export type { ImagineRateLimitStore };

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

export function createFileRateLimitStore(filePath: string): ImagineRateLimitStore {
  let fallback: Record<string, number[]> = {};

  function readAll(): Record<string, number[]> {
    try {
      if (!existsSync(filePath) || isSymlink(filePath)) return fallback;
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, number[]>;
      if (parsed && typeof parsed === "object") fallback = parsed;
    } catch {
      // A warm server process still enforces its local limit if the filesystem
      // becomes unavailable between requests.
    }
    return fallback;
  }
  function writeAll(data: Record<string, number[]>) {
    fallback = data;
    const dir = dirname(filePath);
    const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (isSymlink(dir) || isSymlink(filePath)) return;
      writeFileSync(tmp, JSON.stringify(data), { encoding: "utf8", mode: 0o600, flag: "wx" });
      renameSync(tmp, filePath);
    } catch {
      try { rmSync(tmp, { force: true }); } catch { /* best-effort cleanup */ }
      // Keep the in-process limiter active. Durable daily spend controls remain
      // authoritative and must not be replaced by a filesystem failure.
    }
  }
  return {
    get(key) {
      return [...(readAll()[key] ?? [])];
    },
    set(key, hits) {
      const all = readAll();
      all[key] = [...hits];
      writeAll(all);
    },
  };
}

export const LOCAL_IMAGINE_RATE_LIMIT_PATH = ".data/media-imagine-rate-limit.json";

export function resolveImagineRateLimitPath(
  env: Readonly<{ VERCEL?: string }> = process.env,
  temporaryDirectory = tmpdir(),
): string {
  return env.VERCEL
    ? join(temporaryDirectory, "adrians-mind", "media-imagine-rate-limit.json")
    : LOCAL_IMAGINE_RATE_LIMIT_PATH;
}
