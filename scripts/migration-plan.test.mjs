import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isMigrationFile, migrationName, pendingMigrations, untrackedReleaseMigrations } from "./migration-plan.mjs";
import { projectRoot } from "./with-app-env.mjs";

const AUTH_MIGRATION = "0001_auth.sql";

/**
 * The auth-on copy of the Better Auth schema and its source, or null when the
 * app has not turned sign-in on (the shipped state).
 */
function authSchemaCopy(root) {
  const copy = join(root, "migrations", AUTH_MIGRATION);
  const source = join(root, "migrations/auth", AUTH_MIGRATION);
  if (!existsSync(copy) || !existsSync(source)) return null;
  return { copy: readFileSync(copy, "utf8"), source: readFileSync(source, "utf8") };
}

test("_migrations keys on basename, not path", () => {
  assert.equal(migrationName("/migrations/0002_todos.sql"), "0002_todos.sql");
  assert.equal(migrationName("migrations/auth/0001_auth.sql"), "0001_auth.sql");
  assert.equal(migrationName("0001_auth.sql"), "0001_auth.sql");
  assert.deepEqual(untrackedReleaseMigrations(["0024.sql", "auth", "extra.sql"], ["migrations/0024.sql", "migrations/auth/0001.sql"]), ["extra.sql"]);
  assert.deepEqual(untrackedReleaseMigrations(["0024.sql"], ["migrations/0024.sql"]), []);
});

test("a file already applied from another directory does not re-apply", () => {
  // The auth-on path copies migrations/auth/0001_auth.sql into the globbed
  // directory; a database that already has it must not run it twice.
  assert.deepEqual(pendingMigrations(["/migrations/0001_auth.sql"], ["0001_auth.sql"]), []);
});

test("pending migrations are returned in name order", () => {
  assert.deepEqual(
    pendingMigrations(
      ["/migrations/0003_c.sql", "/migrations/0001_a.sql", "/migrations/0002_b.sql"],
      ["0001_a.sql"],
    ),
    [
      { name: "0002_b.sql", path: "/migrations/0002_b.sql" },
      { name: "0003_c.sql", path: "/migrations/0003_c.sql" },
    ],
  );
});

test("non-.sql entries are dropped (readdir also yields the auth/ directory)", () => {
  assert.equal(isMigrationFile("auth"), false);
  assert.deepEqual(pendingMigrations(["auth", "README.md"], []), []);
});

test("owner schemas are globbed and the auth source stays in migrations/auth", () => {
  const migrationsDir = join(projectRoot(), "migrations");
  assert.deepEqual(
    pendingMigrations(readdirSync(migrationsDir), []).map((item) => item.name),
    [
      "0001_auth.sql",
      "0002_mind.sql",
      "0003_fleet.sql",
      "0004_tool_run.sql",
      "0005_custom_connection.sql",
      "0006_ai_providers.sql",
      "0007_oauth_connections.sql",
      "0008_kimi_runtime.sql",
      "0009_kimi_files.sql",
      "0010_mind_turn_receipts.sql",
      "0011_mind_turn_retryable.sql",
      "0013_imagine_attempts.sql",
      "0015_notion_workspaces.sql",
      "0016_mcp_call_approvals.sql",
      "0017_c1_oauth_contract.sql",
      "0017_c3_provider_readiness.sql",
      "0017_c4_account_attachments.sql",
      "0018_c1_resource_authority.sql",
      "0018_c2_execution_recovery.sql",
      "0018_c3_memory_policy.sql",
      "0018_c4_model_execution_receipts.sql",
      "0019_c1_media_operations.sql",
      "0019_c2_model_profiles.sql",
      "0019_c3_dispatch_controls.sql",
      "0020_c1_device_coordination.sql",
      "0020_c3_media_jobs.sql",
      "0020_c5_usage_ledger.sql",
      "0021_c1_research_skills.sql",
      "0021_c3_financial_policy.sql",
      "0022_c3_media_request_identity.sql",
      "0023_c3_environment_model_catalog.sql",
      "0024_chat_shared_links.sql",
      "0025_composer_queue_transfer.sql",
      "0026_notification_delivery.sql",
      "0027_notification_inbox_marks.sql",
      "0028_managed_browser.sql",
      "0029_managed_browser_controls.sql",
      "0030_better_auth_passkeys.sql",
      "0031_better_auth_authenticator.sql",
      "0032_notification_preference_revisions.sql",
      "0033_account_profile_photo.sql",
      "0034_personal_account_pin.sql",
      "0035_kimi_project_files.sql",
      "0036_nexus_events.sql",
      "0037_hosted_worker_heartbeat.sql",
      "0038_multi_gmail_accounts.sql",
      "0039_hyperbrowser_mcp_oauth.sql",
      "0040_hyperbrowser_cloud_browser.sql",
      "0041_account_profile.sql",
      "0042_router_classifications.sql",
      "0043_frontier_intelligence_index.sql",
      "0044_skill_forge.sql",
      "0045_skill_forge_catalog_records.sql",
      "0046_skill_forge_catalog_backfill_checkpoint.sql",
      "0047_kimi_file_write_receipts.sql",
      "0048_rls_and_indexes.sql",
      "0049_restrictive_rls_policies.sql",
      "0050_complete_rls_policies.sql",
    ],
  );
  assert.ok(readdirSync(join(migrationsDir, "auth")).includes("0001_auth.sql"));
  assert.equal(readdirSync(migrationsDir).includes("0002_mind.sql"), true);
});

test("Skill Forge harvest state persists crash-recovery lease fields", () => {
  const migration = readFileSync(join(projectRoot(), "migrations", "0044_skill_forge.sql"), "utf8");
  assert.match(migration, /lease_token\s+text/i);
  assert.match(migration, /lease_until\s+timestamptz/i);
  assert.match(migration, /add column if not exists lease_token/i);
  assert.match(migration, /add column if not exists lease_until/i);
});


test("Kimi file write receipts bind immutable operation identity to path, content and generation", () => {
  const migration = readFileSync(join(projectRoot(), "migrations", "0047_kimi_file_write_receipts.sql"), "utf8");
  assert.match(migration, /mind_kimi_file_write_state/);
  assert.match(migration, /mind_kimi_file_write_receipt/);
  assert.match(migration, /operation_id text not null/);
  assert.match(migration, /content_sha256 text not null/);
  assert.match(migration, /generation bigint not null/);
  assert.match(migration, /expected_generation bigint not null/);
  assert.match(migration, /status text not null default 'pending'/);
  assert.match(migration, /status in \('pending','committed','conflict'\)/);
  assert.match(migration, /primary key \(user_id, operation_id\)/);
});

test("this workspace's auth schema copy is byte-identical to its source", () => {
  // An edited copy diverges silently: basename keying skips it on a database
  // that already ran the original, and applies it on a fresh PGLite preview.
  const pair = authSchemaCopy(projectRoot());
  if (pair === null) return; // sign-in off — nothing has been copied up
  assert.equal(
    pair.copy,
    pair.source,
    "migrations/0001_auth.sql has been edited — it must stay a verbatim copy of migrations/auth/0001_auth.sql",
  );
});

test("the copy check reads both files and catches an edit", () => {
  const root = mkdtempSync(join(tmpdir(), "auth-schema-"));
  mkdirSync(join(root, "migrations/auth"), { recursive: true });
  writeFileSync(join(root, "migrations/auth", AUTH_MIGRATION), "create table t ();\n");
  assert.equal(authSchemaCopy(root), null);

  writeFileSync(join(root, "migrations", AUTH_MIGRATION), "create table t ();\n");
  const same = authSchemaCopy(root);
  assert.equal(same.copy, same.source);

  writeFileSync(join(root, "migrations", AUTH_MIGRATION), "create table t (x int);\n");
  const drifted = authSchemaCopy(root);
  assert.notEqual(drifted.copy, drifted.source);
});
