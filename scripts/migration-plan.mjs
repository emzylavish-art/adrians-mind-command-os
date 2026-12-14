// @ts-check
/**
 * Migration bookkeeping shared by the two appliers — `scripts/migrate.mjs`
 * (deploy, `readdir`) and `src/lib/db.ts` (PGLite preview, `import.meta.glob`).
 *
 * Applied files are keyed by BASENAME, so the same file applies once no matter
 * which directory it is globbed from. That is what makes the auth schema safe to
 * copy from `migrations/auth/` into `migrations/` when an app turns sign-in on:
 * a database that already has `0001_auth.sql` will not re-run it.
 *
 * Neither applier descends into subdirectories, so `migrations/auth/*.sql` is
 * out of scope for both until it is copied up.
 */

/**
 * The `_migrations` key for a migration path (or bare filename).
 * @param {string} path
 * @returns {string}
 */
export function migrationName(path) {
  return path.split("/").pop() ?? path;
}

/**
 * @param {string} path
 * @returns {boolean}
 */
export function isMigrationFile(path) {
  return path.endsWith(".sql");
}

/**
 * Migrations in `paths` that are not yet in `applied`, in apply order.
 * Non-`.sql` entries (a `readdir` also yields `migrations/auth/`) are dropped.
 * @param {Iterable<string>} paths
 * @param {Iterable<string>} applied
 * @returns {Array<{ name: string, path: string }>}
 */
export function pendingMigrations(paths, applied) {
  const done = new Set(applied);
  return [...paths]
    .filter(isMigrationFile)
    .map((path) => ({ name: migrationName(path), path }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .filter(({ name }) => !done.has(name));
}

/**
 * Top-level `migrations/*.sql` names recorded in the verified revision.
 * Nested `migrations/auth/*.sql` stays out of the automatic inventory.
 * @param {Iterable<string>} trackedPaths
 * @returns {string[]}
 */
export function trackedTopLevelMigrations(trackedPaths) {
  const names = [];
  for (const path of trackedPaths) {
    const normalized = String(path).replace(/\\/g, "/");
    if (!normalized.startsWith("migrations/")) continue;
    const rest = normalized.slice("migrations/".length);
    if (!rest || rest.includes("/") || !isMigrationFile(rest)) continue;
    names.push(rest);
  }
  return names;
}

/**
 * SQL files present on disk that the verified revision does not contain.
 * Release preparation must refuse these instead of applying them.
 * @param {Iterable<string>} presentNames
 * @param {Iterable<string>} trackedPaths
 * @returns {string[]}
 */
export function untrackedReleaseMigrations(presentNames, trackedPaths) {
  const tracked = new Set(trackedTopLevelMigrations(trackedPaths));
  return [...presentNames]
    .map(migrationName)
    .filter((name) => isMigrationFile(name) && !tracked.has(name))
    .sort((left, right) => left.localeCompare(right));
}
