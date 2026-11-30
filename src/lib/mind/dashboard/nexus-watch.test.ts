import assert from "node:assert/strict";
import {test} from "node:test";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {nexusChannel,nexusWatchUrl} from "./nexus-watch-contract.ts";
test("notification channel is owner-specific and cannot contain SQL syntax",()=>{
 assert.match(nexusChannel("owner'); drop table x;--"),/^adrian_nexus_[a-f0-9]{32}$/);
 assert.notEqual(nexusChannel("a"),nexusChannel("b"));
 assert.equal(nexusChannel("a"),"adrian_nexus_"+createHash("md5").update("a").digest("hex"));
});
test("stream rejects transaction poolers and unavailable databases",()=>{
 assert.equal(nexusWatchUrl({}),null);
 assert.equal(nexusWatchUrl({POSTGRES_URL:"postgres://user:pass@host:6543/db"}),null);
 assert.equal(nexusWatchUrl({POSTGRES_URL:"postgres://user:pass@host:5432/db?pgbouncer=true"}),null);
 assert.equal(nexusWatchUrl({POSTGRES_URL_NON_POOLING:"postgres://user:pass@host:5432/db"}),null);
 assert.equal(nexusWatchUrl({POSTGRES_URL:"postgres://user:pass@host:6543/db",POSTGRES_URL_NON_POOLING:"postgres://user:pass@host:5432/db"}),"postgres://user:pass@host:5432/db");
 assert.equal(nexusWatchUrl({POSTGRES_URL:"postgres://postgres.alpha:pass@region.pooler.supabase.com:6543/postgres",POSTGRES_URL_NON_POOLING:"postgres://postgres:pass@db.beta.supabase.co:5432/postgres"}),null);
 assert.equal(nexusWatchUrl({POSTGRES_URL:"postgres://postgres.alpha:pass@region.pooler.supabase.com:6543/postgres",POSTGRES_URL_NON_POOLING:"postgres://postgres:pass@db.alpha.supabase.co:5432/postgres"}),"postgres://postgres:pass@db.alpha.supabase.co:5432/postgres");
 const migration=readFileSync(new URL("../../../../migrations/0036_nexus_events.sql",import.meta.url),"utf8");
 assert.match(migration,/pg_notify\('adrian_nexus_' \|\| md5\(owner_key\), 'changed'\)/);assert.doesNotMatch(migration,/pg_notify\([^;]+payload/);
});
