import assert from "node:assert/strict";
import test from "node:test";
import { getSql, withUserScope } from "./db.ts";

test("withUserScope fails closed on empty or whitespace userId", async () => {
  const sql = await getSql();
  await assert.rejects(
    () => withUserScope("", async () => "nope", sql),
    /non-empty userId/i,
  );
  await assert.rejects(
    () => withUserScope("   ", async () => "nope", sql),
    /non-empty userId/i,
  );
});

test("withUserScope sets app.current_user_id locally and clears on commit and rollback", async () => {
  const sql = await getSql();

  const inside = await withUserScope(
    "user-alpha-123",
    async (tx) => {
      const rows = await tx.query<{ uid: string | null }>(
        "SELECT current_setting('app.current_user_id', true) AS uid",
      );
      return rows[0]?.uid ?? null;
    },
    sql,
  );
  assert.equal(inside, "user-alpha-123");

  const afterCommit = await sql.query<{ uid: string | null }>(
    "SELECT current_setting('app.current_user_id', true) AS uid",
  );
  assert.ok(!afterCommit[0]?.uid, `expected cleared setting after commit, got ${afterCommit[0]?.uid}`);

  await assert.rejects(
    () =>
      withUserScope(
        "user-rollback-999",
        async (tx) => {
          const rows = await tx.query<{ uid: string | null }>(
            "SELECT current_setting('app.current_user_id', true) AS uid",
          );
          assert.equal(rows[0]?.uid, "user-rollback-999");
          throw new Error("intentional rollback");
        },
        sql,
      ),
    /intentional rollback/,
  );

  const afterRollback = await sql.query<{ uid: string | null }>(
    "SELECT current_setting('app.current_user_id', true) AS uid",
  );
  assert.ok(!afterRollback[0]?.uid, `expected cleared setting after rollback, got ${afterRollback[0]?.uid}`);
});

test("withUserScope enforces tenant RLS isolation on mind_* table under non-superuser role", async () => {
  const sql = await getSql();

  // Verify migrations 0048-0050 enabled RLS and created policies on a tenant table.
  const rlsTable = await sql.query<{ tablename: string; rowsecurity: boolean }>(
    `SELECT tablename, rowsecurity
     FROM pg_tables
     WHERE schemaname = 'public' AND tablename = 'mind_user_preferences'`,
  );
  if (rlsTable.length === 0) {
    // Pick any migrated tenant table with owner_id + RLS policy.
    const candidate = await sql.query<{ tablename: string }>(
      `SELECT DISTINCT p.tablename
       FROM pg_policies p
       JOIN information_schema.columns c
         ON c.table_schema = p.schemaname AND c.table_name = p.tablename AND c.column_name = 'owner_id'
       WHERE p.schemaname = 'public' AND p.tablename LIKE 'mind_%'
       LIMIT 1`,
    );
    assert.ok(candidate.length === 1, "expected at least one RLS-protected mind_* tenant table");
  } else {
    assert.equal(rlsTable[0]?.rowsecurity, true);
  }

  // Create a dedicated non-superuser role and probe table mirroring migrations 0049/0050 policy syntax.
  await sql.exec?.(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mind_rls_probe_role') THEN
        CREATE ROLE mind_rls_probe_role NOLOGIN;
      END IF;
    END $$;
    CREATE TABLE IF NOT EXISTS _test_rls_scope_probe (
      id text PRIMARY KEY,
      owner_id text NOT NULL,
      payload text NOT NULL
    );
    ALTER TABLE _test_rls_scope_probe ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS _test_rls_scope_probe_tenant ON _test_rls_scope_probe;
    CREATE POLICY _test_rls_scope_probe_tenant ON _test_rls_scope_probe
      USING (owner_id = current_setting('app.current_user_id', true))
      WITH CHECK (owner_id = current_setting('app.current_user_id', true));
    GRANT SELECT, INSERT, UPDATE, DELETE ON _test_rls_scope_probe TO mind_rls_probe_role;
    TRUNCATE _test_rls_scope_probe;
    INSERT INTO _test_rls_scope_probe (id, owner_id, payload) VALUES
      ('r1', 'tenant-a', 'secret-a'),
      ('r2', 'tenant-b', 'secret-b');
  `);

  const rowsA = await withUserScope(
    "tenant-a",
    async (tx) => {
      await tx.query("SET LOCAL ROLE mind_rls_probe_role");
      return tx.query<{ id: string; owner_id: string; payload: string }>(
        "SELECT id, owner_id, payload FROM _test_rls_scope_probe ORDER BY id",
      );
    },
    sql,
  );
  assert.deepEqual(rowsA, [{ id: "r1", owner_id: "tenant-a", payload: "secret-a" }]);

  const rowsB = await withUserScope(
    "tenant-b",
    async (tx) => {
      await tx.query("SET LOCAL ROLE mind_rls_probe_role");
      return tx.query<{ id: string; owner_id: string; payload: string }>(
        "SELECT id, owner_id, payload FROM _test_rls_scope_probe ORDER BY id",
      );
    },
    sql,
  );
  assert.deepEqual(rowsB, [{ id: "r2", owner_id: "tenant-b", payload: "secret-b" }]);

  // Cross-tenant insert must be blocked by RLS WITH CHECK.
  await assert.rejects(
    () =>
      withUserScope(
        "tenant-a",
        async (tx) => {
          await tx.query("SET LOCAL ROLE mind_rls_probe_role");
          await tx.query(
            "INSERT INTO _test_rls_scope_probe (id, owner_id, payload) VALUES ('r3', 'tenant-b', 'forged')",
          );
        },
        sql,
      ),
    /row-level security/i,
  );
});
