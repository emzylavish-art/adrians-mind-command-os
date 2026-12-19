import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { applyMigrationSet } from "./migration-runner.mjs";

const migrationNames = [
  "0045_skill_forge_catalog_records.sql",
  "0046_skill_forge_catalog_backfill_checkpoint.sql",
];
const migrations = Object.fromEntries(migrationNames.map((name) => [
  name,
  readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
]));
const stableSkills = (skills) => [...skills].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const canonicalize = (value) => Array.isArray(value)
  ? value.map(canonicalize)
  : value && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]))
    : value;
const sourceHash = (catalog) => createHash("sha256")
  .update(JSON.stringify(canonicalize({ ...catalog, skills: stableSkills(catalog.skills) })))
  .digest("hex");

// Deterministic scheduler for synthetic source-row lock ordering. PGlite's test
// harness uses one connection, so this models (but does not validate) database
// lock contention or PostgreSQL isolation behavior.
const syntheticSourceLocks = new Map();
async function withSyntheticSourceLock(key, task) {
  const previous = syntheticSourceLocks.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  const tail = previous.then(() => current);
  syntheticSourceLocks.set(key, tail);
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (syntheticSourceLocks.get(key) === tail) syntheticSourceLocks.delete(key);
  }
}

async function applyCatalogMigrations(db) {
  await db.exec(`
    create table mind_skill_forge_harvest_state (
      id text primary key, revision integer not null, catalog jsonb not null,
      source_results jsonb not null default '[]'::jsonb
    );
    create table mind_skill_forge_catalog (
      owner_id text primary key, revision integer not null, catalog jsonb not null
    );
  `);
  const firstApply = await db.transaction((tx) => applyMigrationSet(tx, migrations));
  assert.deepEqual(firstApply.applied, migrationNames);
  assert.deepEqual((await db.transaction((tx) => applyMigrationSet(tx, migrations))).applied, []);
  assert.equal((await db.query("select relrowsecurity from pg_class where relname='mind_skill_forge_catalog_backfill_checkpoint'")).rows[0].relrowsecurity, true);
  const columns = await db.query("select column_name from information_schema.columns where table_name='mind_skill_forge_catalog_backfill_checkpoint'");
  for (const column of ["source_scope", "source_id", "source_revision", "source_hash", "last_skill_id", "processed_records", "status", "completed_at"]) {
    assert.ok(columns.rows.some(({ column_name }) => column_name === column), `checkpoint column ${column} exists`);
  }
}

/**
 * One synthetic bounded batch. Source identity and hash are immutable for the
 * duration of a run; row writes and cursor advancement commit atomically.
 */
async function completedOwnerRows(db, ownerId) {
  return db.query(`
    select row.record from mind_skill_forge_owner_record row
    join mind_skill_forge_catalog_backfill_checkpoint checkpoint
      on checkpoint.source_scope='owner' and checkpoint.source_id=row.owner_id
      and checkpoint.status='complete' and checkpoint.source_revision=row.source_revision
    join mind_skill_forge_catalog legacy
      on legacy.owner_id=checkpoint.source_id and legacy.revision=checkpoint.source_revision
    where row.owner_id=$1 order by row.skill_id collate "C"
  `, [ownerId]);
}

async function completedSharedRows(db) {
  return db.query(`
    select row.record from mind_skill_forge_shared_record row
    join mind_skill_forge_catalog_backfill_checkpoint checkpoint
      on checkpoint.source_scope='shared' and checkpoint.source_id='global'
      and checkpoint.status='complete' and checkpoint.source_revision=row.source_revision
    join mind_skill_forge_harvest_state legacy
      on legacy.id=checkpoint.source_id and legacy.revision=checkpoint.source_revision
    order by row.skill_id collate "C"
  `);
}

async function restartChangedSource(db, { scope, sourceId }) {
  return db.transaction(async (tx) => {
    const legacyTable = scope === "shared" ? "mind_skill_forge_harvest_state" : "mind_skill_forge_catalog";
    const sourceKey = scope === "shared" ? "id" : "owner_id";
    const legacy = await tx.query(`select revision, catalog from ${legacyTable} where ${sourceKey}=$1`, [sourceId]);
    if (!legacy.rows[0]) throw new Error(`Legacy ${scope} catalog not found.`);
    const revision = Number(legacy.rows[0].revision);
    const hash = sourceHash(legacy.rows[0].catalog);
    const checkpoint = await tx.query(
      "select source_revision, source_hash from mind_skill_forge_catalog_backfill_checkpoint where source_scope=$1 and source_id=$2",
      [scope, sourceId],
    );
    if (!checkpoint.rows[0]) {
      await tx.query(
        "insert into mind_skill_forge_catalog_backfill_checkpoint(source_scope,source_id,source_revision,source_hash) values ($1,$2,$3,$4)",
        [scope, sourceId, revision, hash],
      );
    } else if (checkpoint.rows[0].source_revision !== revision || checkpoint.rows[0].source_hash !== hash) {
      await tx.query(
        `update mind_skill_forge_catalog_backfill_checkpoint set source_revision=$3,source_hash=$4,last_skill_id=null,processed_records=0,status='running',completed_at=null,updated_at=now() where source_scope=$1 and source_id=$2`,
        [scope, sourceId, revision, hash],
      );
    }
    return { revision, hash };
  });
}

async function backfillBatch(db, args) {
  const { scope, sourceId } = args;
  return withSyntheticSourceLock(`${scope}:${sourceId}`, () => runBackfillBatch(db, args));
}

async function runBackfillBatch(db, { scope, sourceId, limit = 2, failAfterRows = false, afterSourceRead }) {
  return db.transaction(async (tx) => {
    const legacyTable = scope === "shared" ? "mind_skill_forge_harvest_state" : "mind_skill_forge_catalog";
    const sourceKey = scope === "shared" ? "id" : "owner_id";
    const legacy = await tx.query(`select revision, catalog from ${legacyTable} where ${sourceKey}=$1`, [sourceId]);
    if (!legacy.rows[0]) throw new Error(`Legacy ${scope} catalog not found.`);
    const revision = Number(legacy.rows[0].revision);
    const catalog = legacy.rows[0].catalog;
    await afterSourceRead?.({ revision, catalog });
    const hash = sourceHash(catalog);
    const checkpoints = await tx.query(
      "select source_revision, source_hash, last_skill_id, processed_records, status from mind_skill_forge_catalog_backfill_checkpoint where source_scope=$1 and source_id=$2",
      [scope, sourceId],
    );
    let checkpoint = checkpoints.rows[0];
    if (checkpoint && (checkpoint.source_revision !== revision || checkpoint.source_hash !== hash)) {
      throw new Error("Source changed during backfill; refusing to resume from a stale checkpoint.");
    }
    if (checkpoint?.status === "complete") return { done: true, processed: 0 };
    if (!checkpoint) {
      await tx.query(
        "insert into mind_skill_forge_catalog_backfill_checkpoint(source_scope,source_id,source_revision,source_hash) values ($1,$2,$3,$4)",
        [scope, sourceId, revision, hash],
      );
      checkpoint = { last_skill_id: null, processed_records: 0 };
    }

    const remaining = stableSkills(catalog.skills).filter((skill) => checkpoint.last_skill_id === null || skill.id > checkpoint.last_skill_id);
    const batch = remaining.slice(0, limit);
    const targetTable = scope === "shared" ? "mind_skill_forge_shared_record" : "mind_skill_forge_owner_record";
    for (const [index, skill] of batch.entries()) {
      const params = [
        ...(scope === "owner" ? [sourceId] : []),
        skill.id, skill.name, skill.category, skill.reviewStatus, skill.enabled, revision, JSON.stringify(skill),
      ];
      const ownerColumns = scope === "owner" ? "owner_id," : "";
      const ownerValues = scope === "owner" ? "$1," : "";
      const shift = scope === "owner" ? 1 : 0;
      await tx.query(
        `insert into ${targetTable}(${ownerColumns}skill_id,canonical_name,category,review_status,enabled,source_revision,record)
         values (${ownerValues}$${1 + shift},$${2 + shift},$${3 + shift},$${4 + shift},$${5 + shift},$${6 + shift},$${7 + shift}::jsonb)
         on conflict ${scope === "owner" ? "(owner_id,skill_id)" : "(skill_id)"} do update set
           canonical_name=excluded.canonical_name, category=excluded.category,
           review_status=excluded.review_status, enabled=excluded.enabled,
           source_revision=excluded.source_revision, record=excluded.record
         where ${targetTable}.source_revision <= excluded.source_revision`,
        params,
      );
      if (failAfterRows && index === 0) throw new Error("synthetic interruption before checkpoint commit");
    }

    const lastSkillId = batch.at(-1)?.id ?? checkpoint.last_skill_id;
    const processed = Number(checkpoint.processed_records) + batch.length;
    await tx.query(
      "update mind_skill_forge_catalog_backfill_checkpoint set last_skill_id=$3, processed_records=$4, updated_at=now() where source_scope=$1 and source_id=$2",
      [scope, sourceId, lastSkillId, processed],
    );
    if (remaining.length > batch.length) return { done: false, processed: batch.length };

    const filter = scope === "owner" ? "owner_id=$1 and source_revision=$2" : "source_revision=$1";
    const verifyParams = scope === "owner" ? [sourceId, revision] : [revision];
    const rows = await tx.query(`select record from ${targetTable} where ${filter} order by skill_id collate "C"`, verifyParams);
    const actualSkills = rows.rows.map(({ record }) => record);
    const actualHash = sourceHash({ ...catalog, skills: actualSkills });
    if (actualHash !== hash || processed !== catalog.skills.length) {
      throw new Error("Backfill reconciliation failed; checkpoint remains uncommitted for this batch.");
    }
    if (scope === "owner") {
      await tx.query("delete from mind_skill_forge_owner_record where owner_id=$1 and source_revision<>$2", [sourceId, revision]);
    } else {
      await tx.query("delete from mind_skill_forge_shared_record where source_revision<>$1", [revision]);
    }
    await tx.query(
      "update mind_skill_forge_catalog_backfill_checkpoint set status='complete', completed_at=now(), updated_at=now() where source_scope=$1 and source_id=$2",
      [scope, sourceId],
    );
    return { done: true, processed: batch.length };
  });
}

const record = (id, name, extra = {}) => ({
  id, name, category: "utility", subcategory: "", description: `Description for ${id}`,
  platform: "fixture", sourceUrls: [], endpoint: { kind: "link", url: `https://example.test/${id}` },
  requiredCredentials: [], permissionScope: "read", risk: "low",
  costPerCall: { currency: "USD", amount: null, basis: "" },
  rateLimit: { requestsPerMinute: null, notes: "" }, health: "unknown", reviewStatus: "pending",
  lastVerifiedAt: null, fallbackChain: [], enabled: false,
  modelRoute: { preferredModel: null, useRecoveredFreeModelFallback: false },
  ...extra,
});

const makeCatalog = (skills) => ({ version: 1, updatedAt: "2026-12-15T00:00:00.000Z", skills });

test("catalog backfill commits bounded batches and resumes deterministically after interruption", async () => {
  const db = await PGlite.create();
  try {
    await applyCatalogMigrations(db);
    const shared = makeCatalog([record("shared-a", "Shared Alpha"), record("shared-b", "Shared Beta")]);
    const ownerCatalog = makeCatalog([
      record("same-id", "Owner-specific interpretation", { enabled: true, reviewStatus: "rejected" }),
      record("owner-b", "Owner Beta"), record("owner-c", "Owner Gamma"),
    ]);
    await db.query("insert into mind_skill_forge_harvest_state(id,revision,catalog) values ('global',4,$1::jsonb)", [JSON.stringify(shared)]);
    await db.query("insert into mind_skill_forge_catalog(owner_id,revision,catalog) values ('owner-a',7,$1::jsonb)", [JSON.stringify(ownerCatalog)]);

    assert.deepEqual(await backfillBatch(db, { scope: "owner", sourceId: "owner-a" }), { done: false, processed: 2 });
    const afterFirstBatch = await db.query("select last_skill_id, processed_records, status from mind_skill_forge_catalog_backfill_checkpoint where source_scope='owner' and source_id='owner-a'");
    assert.deepEqual(afterFirstBatch.rows[0], { last_skill_id: "owner-c", processed_records: 2, status: "running" });
    assert.equal((await completedOwnerRows(db, "owner-a")).rows.length, 0, "partial row sets are not eligible before a completed checkpoint");

    // A process restart is represented by a fresh call; the durable checkpoint
    // selects only IDs after the committed cursor, so the first batch is not replayed.
    assert.deepEqual(await backfillBatch(db, { scope: "owner", sourceId: "owner-a" }), { done: true, processed: 1 });
    const finished = await db.query("select source_revision, processed_records, status, source_hash from mind_skill_forge_catalog_backfill_checkpoint where source_scope='owner' and source_id='owner-a'");
    assert.deepEqual(finished.rows[0], { source_revision: 7, processed_records: 3, status: "complete", source_hash: sourceHash(ownerCatalog) });
    const persistedOwner = await db.query("select skill_id, record, source_revision from mind_skill_forge_owner_record where owner_id='owner-a' order by skill_id collate \"C\"");
    assert.deepEqual(persistedOwner.rows.map(({ skill_id }) => skill_id), ["owner-b", "owner-c", "same-id"]);
    assert.equal(persistedOwner.rows.find(({ skill_id }) => skill_id === "same-id").record.reviewStatus, "rejected");
    assert.ok(persistedOwner.rows.every(({ source_revision }) => source_revision === 7));
    assert.equal((await completedOwnerRows(db, "owner-a")).rows.length, 3, "a complete checkpoint exposes the reconciled generation");
    await db.query("update mind_skill_forge_catalog set revision=8 where owner_id='owner-a'");
    assert.equal((await completedOwnerRows(db, "owner-a")).rows.length, 0, "a stale completed generation is hidden after source revision changes");

    // The shared source has an independent checkpoint/table identity even when IDs overlap.
    const sharedRevision5 = makeCatalog([record("same-id", "Shared version")]);
    await db.query("update mind_skill_forge_harvest_state set revision=5,catalog=$1::jsonb where id='global'", [JSON.stringify(sharedRevision5)]);
    assert.deepEqual(await backfillBatch(db, { scope: "shared", sourceId: "global" }), { done: true, processed: 1 });
    assert.deepEqual(await backfillBatch(db, { scope: "shared", sourceId: "global" }), { done: true, processed: 0 });
    assert.equal((await db.query("select count(*)::int as count from mind_skill_forge_shared_record where skill_id='same-id'")).rows[0].count, 1);
    assert.equal((await db.query("select record->>'name' as name from mind_skill_forge_shared_record where skill_id='same-id'")).rows[0].name, "Shared version");
    assert.equal((await db.query("select record->>'name' as name from mind_skill_forge_owner_record where owner_id='owner-a' and skill_id='same-id'")).rows[0].name, "Owner-specific interpretation");
  } finally {
    await db.close();
  }
});

test("catalog backfill replaces changed sources without exposing partial generations or retaining removed records", async () => {
  const db = await PGlite.create();
  try {
    await applyCatalogMigrations(db);
    await db.exec(`
      create table mind_skill_forge_catalog_history (
        owner_id text not null, version integer not null, catalog jsonb not null,
        change_summary jsonb not null, primary key(owner_id,version)
      );
    `);
    const original = makeCatalog([record("a", "Alpha v1"), record("b", "Removed later"), record("c", "Gamma")]);
    await db.query("insert into mind_skill_forge_catalog(owner_id,revision,catalog) values ('owner-replace',1,$1::jsonb)", [JSON.stringify(original)]);
    await db.query("insert into mind_skill_forge_catalog_history(owner_id,version,catalog,change_summary) values ('owner-replace',1,$1::jsonb,$2::jsonb)", [JSON.stringify(original), JSON.stringify({ changed: ["initial"] })]);
    assert.deepEqual(await backfillBatch(db, { scope: "owner", sourceId: "owner-replace", limit: 2 }), { done: false, processed: 2 });
    assert.deepEqual(await backfillBatch(db, { scope: "owner", sourceId: "owner-replace", limit: 2 }), { done: true, processed: 1 });
    assert.equal((await completedOwnerRows(db, "owner-replace")).rows.length, 3);

    const revised = makeCatalog([
      record("a", "Alpha v2", { reviewStatus: "accepted", enabled: true, lastVerifiedAt: "2026-12-01T00:00:00.000Z" }),
      record("c", "Gamma retained"), record("d", "New Delta"),
    ]);
    await db.transaction(async (tx) => {
      const updated = await tx.query(
        "update mind_skill_forge_catalog set revision=2,catalog=$2::jsonb where owner_id=$1 and revision=1",
        ["owner-replace", JSON.stringify(revised)],
      );
      assert.equal(updated.rowCount, 1, "synthetic owner edit advances the legacy revision under its optimistic fence");
      await tx.query(
        "insert into mind_skill_forge_catalog_history(owner_id,version,catalog,change_summary) values ('owner-replace',2,$1::jsonb,$2::jsonb)",
        [JSON.stringify(revised), JSON.stringify({ changed: ["name", "records"] })],
      );
    });
    const staleConcurrentEdit = makeCatalog([record("a", "Competing stale name")]);
    const lostRace = await db.query(
      "update mind_skill_forge_catalog set revision=3,catalog=$2::jsonb where owner_id=$1 and revision=1",
      ["owner-replace", JSON.stringify(staleConcurrentEdit)],
    );
    assert.equal(lostRace.rowCount, 0, "a competing stale full-catalog edit loses the optimistic revision race without replacing the winner");
    assert.deepEqual((await db.query("select revision,catalog from mind_skill_forge_catalog where owner_id='owner-replace'")).rows[0], { revision: 2, catalog: revised });
    assert.deepEqual((await db.query("select version from mind_skill_forge_catalog_history where owner_id='owner-replace' order by version")).rows.map(({ version }) => version), [1, 2]);
    await assert.rejects(backfillBatch(db, { scope: "owner", sourceId: "owner-replace", limit: 1 }), /Source changed during backfill/);
    assert.equal((await completedOwnerRows(db, "owner-replace")).rows.length, 0, "stale v1 is hidden as soon as legacy revision becomes v2");

    assert.deepEqual(await restartChangedSource(db, { scope: "owner", sourceId: "owner-replace" }), { revision: 2, hash: sourceHash(revised) });
    assert.deepEqual(await backfillBatch(db, { scope: "owner", sourceId: "owner-replace", limit: 1 }), { done: false, processed: 1 });
    assert.equal((await completedOwnerRows(db, "owner-replace")).rows.length, 0, "v2 remains hidden while its import is partial");
    assert.deepEqual(await backfillBatch(db, { scope: "owner", sourceId: "owner-replace", limit: 1 }), { done: false, processed: 1 });
    assert.equal((await completedOwnerRows(db, "owner-replace")).rows.length, 0);
    assert.deepEqual(await backfillBatch(db, { scope: "owner", sourceId: "owner-replace", limit: 1 }), { done: true, processed: 1 });

    const visible = await completedOwnerRows(db, "owner-replace");
    assert.deepEqual(visible.rows.map(({ record: persisted }) => persisted.id), ["a", "c", "d"]);
    const acceptedOwnerRecord = visible.rows.find(({ record: persisted }) => persisted.id === "a").record;
    assert.equal(acceptedOwnerRecord.name, "Alpha v2");
    assert.equal(acceptedOwnerRecord.reviewStatus, "accepted");
    assert.equal(acceptedOwnerRecord.enabled, true);
    assert.equal(acceptedOwnerRecord.lastVerifiedAt, "2026-12-01T00:00:00.000Z");
    assert.equal((await db.query("select count(*)::int as count from mind_skill_forge_owner_record where owner_id='owner-replace' and skill_id='b'")).rows[0].count, 0);
    const preservedHistory = await db.query("select version,catalog,change_summary from mind_skill_forge_catalog_history where owner_id='owner-replace' order by version");
    assert.deepEqual(preservedHistory.rows.map(({ version }) => version), [1, 2]);
    assert.deepEqual(preservedHistory.rows.map(({ catalog }) => catalog), [original, revised]);
    assert.deepEqual(preservedHistory.rows[1].change_summary, { changed: ["name", "records"] });
  } finally {
    await db.close();
  }
});

test("shared harvest replacement removes stale shared rows only after the new generation completes", async () => {
  const db = await PGlite.create();
  try {
    await applyCatalogMigrations(db);
    const original = makeCatalog([record("a", "Shared Alpha v1"), record("b", "Removed shared entry")]);
    await db.query("insert into mind_skill_forge_harvest_state(id,revision,catalog) values ('global',6,$1::jsonb)", [JSON.stringify(original)]);
    assert.deepEqual(await backfillBatch(db, { scope: "shared", sourceId: "global" }), { done: true, processed: 2 });
    assert.equal((await completedSharedRows(db)).rows.length, 2);

    const revised = makeCatalog([record("a", "Shared Alpha v2"), record("c", "New shared entry")]);
    await db.query("update mind_skill_forge_harvest_state set revision=7,catalog=$1::jsonb where id='global'", [JSON.stringify(revised)]);
    assert.equal((await completedSharedRows(db)).rows.length, 0);
    await assert.rejects(backfillBatch(db, { scope: "shared", sourceId: "global" }), /Source changed during backfill/);
    await restartChangedSource(db, { scope: "shared", sourceId: "global" });
    assert.deepEqual(await backfillBatch(db, { scope: "shared", sourceId: "global", limit: 1 }), { done: false, processed: 1 });
    assert.equal((await completedSharedRows(db)).rows.length, 0);
    assert.deepEqual(await backfillBatch(db, { scope: "shared", sourceId: "global", limit: 1 }), { done: true, processed: 1 });
    const visible = await completedSharedRows(db);
    assert.deepEqual(visible.rows.map(({ record: persisted }) => persisted.id), ["a", "c"]);
    assert.equal((await db.query("select count(*)::int as count from mind_skill_forge_shared_record where skill_id='b'")).rows[0].count, 0);
  } finally {
    await db.close();
  }
});

test("shared backfill preserves successful and stale records from a partial harvest with truthful source outcomes", async () => {
  const db = await PGlite.create();
  try {
    await applyCatalogMigrations(db);
    const successful = record("fresh-directory-entry", "Fresh result", { health: "healthy", reviewStatus: "pending", sourceUrls: ["https://success.example/catalog"] });
    const staleAfterFailure = record("previously-verified-entry", "Prior verified result", {
      health: "stale", reviewStatus: "accepted", enabled: true,
      lastVerifiedAt: "2026-11-01T00:00:00.000Z", sourceUrls: ["https://failed.example/catalog"],
    });
    const partialCatalog = makeCatalog([successful, staleAfterFailure]);
    const outcomes = [
      { sourceId: "success-feed", ok: true, added: 1, errors: [] },
      { sourceId: "failed-feed", ok: false, added: 0, errors: ["synthetic timeout"] },
    ];
    await db.query(
      "insert into mind_skill_forge_harvest_state(id,revision,catalog,source_results) values ('global',11,$1::jsonb,$2::jsonb)",
      [JSON.stringify(partialCatalog), JSON.stringify(outcomes)],
    );

    assert.deepEqual(await backfillBatch(db, { scope: "shared", sourceId: "global", limit: 1 }), { done: false, processed: 1 });
    assert.equal((await completedSharedRows(db)).rows.length, 0);
    assert.deepEqual(await backfillBatch(db, { scope: "shared", sourceId: "global", limit: 1 }), { done: true, processed: 1 });
    const records = await completedSharedRows(db);
    assert.deepEqual(records.rows.map(({ record: persisted }) => persisted), [successful, staleAfterFailure]);
    assert.deepEqual((await db.query("select source_results from mind_skill_forge_harvest_state where id='global'")).rows[0].source_results, outcomes);
  } finally {
    await db.close();
  }
});

test("a synthetic source-row lock fences a competing owner edit behind an interrupted batch", async () => {
  const db = await PGlite.create();
  try {
    await applyCatalogMigrations(db);
    await db.exec(`
      create table mind_skill_forge_catalog_history (
        owner_id text not null, version integer not null, catalog jsonb not null,
        change_summary jsonb not null, primary key(owner_id,version)
      );
    `);
    const original = makeCatalog([record("a", "Alpha v1"), record("b", "Removed by winner"), record("c", "Gamma")]);
    const winner = makeCatalog([record("a", "Alpha v2"), record("c", "Gamma retained")]);
    await db.query("insert into mind_skill_forge_catalog(owner_id,revision,catalog) values ('owner-lock',1,$1::jsonb)", [JSON.stringify(original)]);
    await db.query(
      "insert into mind_skill_forge_catalog_history(owner_id,version,catalog,change_summary) values ('owner-lock',1,$1::jsonb,$2::jsonb)",
      [JSON.stringify(original), JSON.stringify({ changed: ["initial"] })],
    );

    assert.deepEqual(await backfillBatch(db, { scope: "owner", sourceId: "owner-lock", limit: 1 }), { done: false, processed: 1 });

    let sourceRead;
    const observedSourceRead = new Promise((resolve) => { sourceRead = resolve; });
    let allowBatchCommit;
    const batchMayCommit = new Promise((resolve) => { allowBatchCommit = resolve; });
    const batch = backfillBatch(db, {
      scope: "owner", sourceId: "owner-lock", limit: 1, failAfterRows: true,
      afterSourceRead: async ({ revision }) => {
        assert.equal(revision, 1);
        sourceRead();
        await batchMayCommit;
      },
    });
    await observedSourceRead;

    let writerAttempted;
    const writerHasAttempted = new Promise((resolve) => { writerAttempted = resolve; });
    let writerCommitted = false;
    const writer = (async () => {
      writerAttempted();
      return withSyntheticSourceLock("owner:owner-lock", async () => {
        const result = await db.transaction(async (tx) => {
          const updated = await tx.query(
            "update mind_skill_forge_catalog set revision=2,catalog=$2::jsonb where owner_id=$1 and revision=1",
            ["owner-lock", JSON.stringify(winner)],
          );
          assert.equal(updated.rowCount, 1, "winner uses the expected-revision predicate");
          await tx.query(
            "insert into mind_skill_forge_catalog_history(owner_id,version,catalog,change_summary) values ('owner-lock',2,$1::jsonb,$2::jsonb)",
            [JSON.stringify(winner), JSON.stringify({ changed: ["name", "records"] })],
          );
          return updated.rowCount;
        });
        writerCommitted = true;
        return result;
      });
    })();
    await writerHasAttempted;
    await Promise.resolve();
    assert.equal(writerCommitted, false, "the competing writer cannot enter the protected source section before the batch releases its lock");

    allowBatchCommit();
    const [batchResult, writerResult] = await Promise.allSettled([batch, writer]);
    assert.equal(batchResult.status, "rejected");
    assert.match(batchResult.reason.message, /synthetic interruption before checkpoint commit/);
    assert.equal(writerResult.status, "fulfilled");
    assert.equal(writerResult.value, 1);
    assert.equal(writerCommitted, true);
    assert.deepEqual((await db.query("select source_hash,last_skill_id,processed_records,status from mind_skill_forge_catalog_backfill_checkpoint where source_scope='owner' and source_id='owner-lock'")).rows[0], {
      source_hash: sourceHash(original),
      last_skill_id: "a",
      processed_records: 1,
      status: "running",
    }, "the failed batch rolls its cursor back to the previously committed boundary");
    assert.equal((await db.query("select count(*)::int as count from mind_skill_forge_owner_record where owner_id='owner-lock'")).rows[0].count, 1, "the interrupted second batch leaves no partial row behind");
    assert.equal((await db.query("select revision from mind_skill_forge_catalog where owner_id='owner-lock'")).rows[0].revision, 2);
    assert.equal((await completedOwnerRows(db, "owner-lock")).rows.length, 0, "the old partial generation is ineligible after the winning source revision commits");
    await assert.rejects(backfillBatch(db, { scope: "owner", sourceId: "owner-lock", limit: 1 }), /Source changed during backfill/);

    assert.deepEqual(await restartChangedSource(db, { scope: "owner", sourceId: "owner-lock" }), { revision: 2, hash: sourceHash(winner) });
    assert.deepEqual(await backfillBatch(db, { scope: "owner", sourceId: "owner-lock", limit: 1 }), { done: false, processed: 1 });
    assert.deepEqual(await backfillBatch(db, { scope: "owner", sourceId: "owner-lock", limit: 1 }), { done: true, processed: 1 });
    assert.deepEqual((await completedOwnerRows(db, "owner-lock")).rows.map(({ record: persisted }) => persisted), winner.skills);
    assert.deepEqual((await db.query("select version,catalog from mind_skill_forge_catalog_history where owner_id='owner-lock' order by version")).rows, [
      { version: 1, catalog: original }, { version: 2, catalog: winner },
    ]);
    assert.equal((await db.query("select count(*)::int as count from mind_skill_forge_owner_record where owner_id='owner-lock' and skill_id='b'")).rows[0].count, 0);
  } finally {
    await db.close();
  }
});

test("catalog backfill rolls row writes back with a failed batch and rejects a changed source revision", async () => {
  const db = await PGlite.create();
  try {
    await applyCatalogMigrations(db);
    const original = makeCatalog([record("a", "Alpha"), record("b", "Beta")]);
    await db.query("insert into mind_skill_forge_catalog(owner_id,revision,catalog) values ('owner-x',3,$1::jsonb)", [JSON.stringify(original)]);
    await assert.rejects(
      backfillBatch(db, { scope: "owner", sourceId: "owner-x", failAfterRows: true }),
      /synthetic interruption/,
    );
    assert.equal((await db.query("select count(*)::int as count from mind_skill_forge_owner_record")).rows[0].count, 0);
    assert.equal((await db.query("select count(*)::int as count from mind_skill_forge_catalog_backfill_checkpoint")).rows[0].count, 0);

    await backfillBatch(db, { scope: "owner", sourceId: "owner-x", limit: 1 });
    const changed = makeCatalog([record("a", "Alpha changed"), record("b", "Beta"), record("c", "New record")]);
    await db.query("update mind_skill_forge_catalog set catalog=$2::jsonb where owner_id=$1", ["owner-x", JSON.stringify(changed)]);
    await assert.rejects(
      backfillBatch(db, { scope: "owner", sourceId: "owner-x", limit: 1 }),
      /Source changed during backfill/,
    );
    await db.query("update mind_skill_forge_catalog set revision=4 where owner_id='owner-x'");
    await assert.rejects(
      backfillBatch(db, { scope: "owner", sourceId: "owner-x", limit: 1 }),
      /Source changed during backfill/,
    );
    assert.equal((await db.query("select count(*)::int as count from mind_skill_forge_owner_record where owner_id='owner-x'")).rows[0].count, 1);
    assert.equal((await db.query("select source_revision, status from mind_skill_forge_catalog_backfill_checkpoint where source_scope='owner' and source_id='owner-x'")).rows[0].source_revision, 3);
  } finally {
    await db.close();
  }
});
