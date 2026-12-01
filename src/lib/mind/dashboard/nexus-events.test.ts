import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { nexusChannel } from "./nexus-watch-contract.ts";
test("Nexus notification migration covers owner and user scoped commits without revealing payloads",async()=>{
 const db=new PGlite();
 try{
  await db.exec("create table mind_snapshot(user_id text primary key,payload jsonb);create table mind_oauth_connections(owner_id text primary key,secret text);");
  await db.exec(readFileSync(new URL("../../../../migrations/0036_nexus_events.sql",import.meta.url),"utf8"));
  const a:string[]=[],b:string[]=[];
  const stopA=await db.listen(nexusChannel("owner-a"),payload=>a.push(payload));
  const stopB=await db.listen(nexusChannel("owner-b"),payload=>b.push(payload));
  await db.exec("insert into mind_snapshot values('owner-a','{\"secret\":\"hidden\"}');");
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(a,["changed"]);assert.deepEqual(b,[]);
  await db.exec("insert into mind_oauth_connections values('owner-b','hidden');");
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(a,["changed"]);assert.deepEqual(b,["changed"]);
  await db.exec("begin; update mind_snapshot set payload='{}' where user_id='owner-a'; rollback;");
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(a,["changed"]);assert.deepEqual(b,["changed"]);
  await stopA();await stopB();
 }finally{await db.close();}
});
