import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { applyMigrationSet } from "./migration-runner.mjs";

const migrationName = "0045_skill_forge_catalog_records.sql";
const migration = readFileSync(new URL(`../migrations/${migrationName}`, import.meta.url), "utf8");
const checkpointMigrationName = "0046_skill_forge_catalog_backfill_checkpoint.sql";
const checkpointMigration = readFileSync(new URL(`../migrations/${checkpointMigrationName}`, import.meta.url), "utf8");

test("catalog-row schema migration is additive, replay-safe, indexed for facets, and leaves legacy JSONB untouched", async () => {
  const db = await PGlite.create();
  try {
    await db.exec(`
      create table mind_skill_forge_harvest_state (id text primary key, catalog jsonb not null);
      create table mind_skill_forge_catalog (owner_id text primary key, catalog jsonb not null);
    `);
    const shared = { version: 1, skills: [{ id: "shared-a", name: "Alpha", opaque: { future: true } }] };
    const owner = { version: 1, skills: [{ id: "shared-a", name: "Alpha override", opaque: { future: true }, extension: [1, 2] }] };
    await db.query("insert into mind_skill_forge_harvest_state(id,catalog) values ('global',$1::jsonb)", [JSON.stringify(shared)]);
    await db.query("insert into mind_skill_forge_catalog(owner_id,catalog) values ($1,$2::jsonb)", ["owner-a", JSON.stringify(owner)]);

    const sources = { [migrationName]: migration };
    const result = await db.transaction((tx) => applyMigrationSet(tx, sources));
    assert.deepEqual(result.applied, [migrationName]);
    assert.equal((await db.query("select count(*)::int as n from mind_skill_forge_shared_record")).rows[0].n, 0);
    assert.equal((await db.query("select count(*)::int as n from mind_skill_forge_owner_record")).rows[0].n, 0);
    assert.deepEqual((await db.query("select catalog from mind_skill_forge_harvest_state where id='global'")).rows[0].catalog, shared);
    assert.deepEqual((await db.query("select catalog from mind_skill_forge_catalog where owner_id='owner-a'")).rows[0].catalog, owner);

    await db.query("insert into mind_skill_forge_shared_record(skill_id,canonical_name,category,review_status,record) values ($1,$2,$3,$4,$5::jsonb)", ["shared-a", "Alpha", "utility", "approved", JSON.stringify(shared.skills[0])]);
    await db.query("insert into mind_skill_forge_owner_record(owner_id,skill_id,canonical_name,category,review_status,enabled,record) values ($1,$2,$3,$4,$5,true,$6::jsonb)", ["owner-a", "shared-a", "Alpha override", "utility", "approved", JSON.stringify(owner.skills[0])]);
    const otherOwner = { id: "shared-a", name: "Owner B private interpretation", endpoint: { kind: "link", url: "https://owner-b.example/tool" } };
    await db.query("insert into mind_skill_forge_owner_record(owner_id,skill_id,canonical_name,category,review_status,enabled,record) values ($1,$2,$3,$4,$5,false,$6::jsonb)", ["owner-b", "shared-a", otherOwner.name, "browser", "pending", JSON.stringify(otherOwner)]);
    assert.deepEqual((await db.query("select record from mind_skill_forge_owner_record where owner_id=$1 and skill_id=$2", ["owner-a", "shared-a"])).rows[0].record, owner.skills[0]);
    assert.deepEqual((await db.query("select record from mind_skill_forge_owner_record where owner_id=$1 and skill_id=$2", ["owner-b", "shared-a"])).rows[0].record, otherOwner);
    assert.equal((await db.query("select count(*)::int as n from mind_skill_forge_owner_record where owner_id=$1", ["owner-a"])).rows[0].n, 1);

    const indexes = await db.query("select indexname from pg_indexes where tablename in ('mind_skill_forge_shared_record','mind_skill_forge_owner_record')");
    assert.ok(indexes.rows.some(({ indexname }) => indexname === "mind_skill_forge_shared_record_facets_idx"));
    assert.ok(indexes.rows.some(({ indexname }) => indexname === "mind_skill_forge_owner_record_facets_idx"));
    assert.equal((await db.query("select relrowsecurity from pg_class where relname='mind_skill_forge_owner_record'")).rows[0].relrowsecurity, true);
    assert.deepEqual((await db.transaction((tx) => applyMigrationSet(tx, sources))).applied, []);
  } finally {
    await db.close();
  }
});

test("catalog rows and checkpoints remain deny-by-default under RLS until runtime policies are designed", async () => {
  const db = await PGlite.create();
  try {
    await db.exec(`
      create table mind_skill_forge_harvest_state (id text primary key, catalog jsonb not null);
      create table mind_skill_forge_catalog (owner_id text primary key, catalog jsonb not null);
    `);
    await db.transaction((tx) => applyMigrationSet(tx, {
      [migrationName]: migration,
      [checkpointMigrationName]: checkpointMigration,
    }));
    await db.query("insert into mind_skill_forge_shared_record(skill_id,canonical_name,category,review_status,record) values ('shared-a','Alpha','utility','approved','{}'::jsonb)");
    await db.query("insert into mind_skill_forge_owner_record(owner_id,skill_id,canonical_name,category,review_status,record) values ('owner-a','private-a','Private alpha','utility','pending','{}'::jsonb)");
    await db.query("insert into mind_skill_forge_catalog_backfill_checkpoint(source_scope,source_id,source_revision,source_hash) values ('owner','owner-a',0,$1)", ["a".repeat(64)]);
    await db.exec(`
      create role skill_forge_runtime;
      grant select, insert on mind_skill_forge_shared_record, mind_skill_forge_owner_record, mind_skill_forge_catalog_backfill_checkpoint to skill_forge_runtime;
    `);

    const policies = await db.query(`
      select tablename, policyname from pg_policies
      where tablename in ('mind_skill_forge_shared_record','mind_skill_forge_owner_record','mind_skill_forge_catalog_backfill_checkpoint')
    `);
    assert.deepEqual(policies.rows, [], "runtime policies must be reviewed before any application role can read catalog rows");

    await db.exec("set role skill_forge_runtime");
    assert.deepEqual((await db.query("select skill_id from mind_skill_forge_shared_record")).rows, []);
    assert.deepEqual((await db.query("select skill_id from mind_skill_forge_owner_record")).rows, []);
    assert.deepEqual((await db.query("select source_id from mind_skill_forge_catalog_backfill_checkpoint")).rows, []);
    await assert.rejects(
      db.query("insert into mind_skill_forge_shared_record(skill_id,canonical_name,category,review_status,record) values ('injected','Injected','utility','approved','{}'::jsonb)"),
      /row-level security policy/i,
    );
    await assert.rejects(
      db.query("insert into mind_skill_forge_owner_record(owner_id,skill_id,canonical_name,category,review_status,record) values ('owner-b','injected','Injected','utility','pending','{}'::jsonb)"),
      /row-level security policy/i,
    );
    await assert.rejects(
      db.query("insert into mind_skill_forge_catalog_backfill_checkpoint(source_scope,source_id,source_revision,source_hash) values ('shared','global',0,$1)", ["b".repeat(64)]),
      /row-level security policy/i,
    );
    await db.exec("reset role");
    assert.equal((await db.query("select count(*)::int as n from mind_skill_forge_shared_record")).rows[0].n, 1);
    assert.equal((await db.query("select count(*)::int as n from mind_skill_forge_owner_record")).rows[0].n, 1);
    assert.equal((await db.query("select count(*)::int as n from mind_skill_forge_catalog_backfill_checkpoint")).rows[0].n, 1);
  } finally {
    await db.close();
  }
});

test("catalog row/checkpoint migrations preserve legacy revisions and append-only history snapshots", async () => {
  const db = await PGlite.create();
  try {
    await db.exec(`
      create table mind_skill_forge_harvest_state (
        id text primary key, revision integer not null, catalog jsonb not null,
        last_run_at timestamptz, next_run_at timestamptz, lease_token text, lease_until timestamptz,
        source_results jsonb not null default '[]'::jsonb
      );
      create table mind_skill_forge_catalog (
        owner_id text primary key, revision integer not null, catalog jsonb not null, updated_at timestamptz not null default now()
      );
      create table mind_skill_forge_harvest_history (
        version integer primary key, catalog jsonb not null, change_summary jsonb not null default '{}'::jsonb,
        source_results jsonb not null default '[]'::jsonb, created_at timestamptz not null default now()
      );
      create table mind_skill_forge_catalog_history (
        owner_id text not null, version integer not null, catalog jsonb not null,
        change_summary jsonb not null default '{}'::jsonb, created_at timestamptz not null default now(),
        primary key(owner_id,version)
      );
    `);
    const ownerSnapshot = { version: 3, skills: [{ id: "owner-row", name: "Owner snapshot" }] };
    const sharedSnapshot = { version: 5, skills: [{ id: "shared-row", name: "Shared snapshot" }] };
    const ownerHistory = { version: 2, skills: [{ id: "owner-row", name: "Prior owner snapshot" }] };
    const harvestHistory = { version: 4, skills: [{ id: "shared-row", name: "Prior shared snapshot" }] };
    await db.query("insert into mind_skill_forge_catalog(owner_id,revision,catalog) values ('owner-a',9,$1::jsonb)", [JSON.stringify(ownerSnapshot)]);
    await db.query("insert into mind_skill_forge_catalog_history(owner_id,version,catalog,change_summary) values ('owner-a',8,$1::jsonb,$2::jsonb)", [JSON.stringify(ownerHistory), JSON.stringify({ changed: ["name"] })]);
    await db.query("insert into mind_skill_forge_harvest_state(id,revision,catalog) values ('global',17,$1::jsonb)", [JSON.stringify(sharedSnapshot)]);
    await db.query("insert into mind_skill_forge_harvest_history(version,catalog,change_summary) values (16,$1::jsonb,$2::jsonb)", [JSON.stringify(harvestHistory), JSON.stringify({ changed: ["description"] })]);

    const sources = { [migrationName]: migration, [checkpointMigrationName]: checkpointMigration };
    const applied = await db.transaction((tx) => applyMigrationSet(tx, sources));
    assert.deepEqual(applied.applied, [migrationName, checkpointMigrationName]);
    assert.deepEqual((await db.query("select revision,catalog from mind_skill_forge_catalog where owner_id='owner-a'")).rows[0], { revision: 9, catalog: ownerSnapshot });
    assert.deepEqual((await db.query("select catalog from mind_skill_forge_catalog_history where owner_id='owner-a' and version=8")).rows[0].catalog, ownerHistory);
    assert.deepEqual((await db.query("select revision,catalog from mind_skill_forge_harvest_state where id='global'")).rows[0], { revision: 17, catalog: sharedSnapshot });
    assert.deepEqual((await db.query("select catalog from mind_skill_forge_harvest_history where version=16")).rows[0].catalog, harvestHistory);
    assert.equal((await db.query("select count(*)::int as count from mind_skill_forge_shared_record")).rows[0].count, 0);
    assert.equal((await db.query("select count(*)::int as count from mind_skill_forge_owner_record")).rows[0].count, 0);
    assert.equal((await db.query("select count(*)::int as count from mind_skill_forge_catalog_backfill_checkpoint")).rows[0].count, 0);
    assert.deepEqual((await db.transaction((tx) => applyMigrationSet(tx, sources))).applied, []);
  } finally {
    await db.close();
  }
});
