import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { accountFileOperation } from "./account-workspace.ts";
import { fileRevision } from "./file-revision.ts";
import type { Sql } from "../../db.ts";

test("Work files are isolated by current account and active project, with revision checks and legacy preservation", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const name of ["0002_mind.sql", "0009_kimi_files.sql", "0035_kimi_project_files.sql", "0045_kimi_file_write_receipts.sql"]) {
    await db.exec(await readFile(new URL("../../../../migrations/" + name, import.meta.url), "utf8"));
  }
  const adapter = (driver: Pick<PGlite, "query">) => ({
    query: async <T>(text: string, params: unknown[]) => (await driver.query<T>(text, params)).rows,
  } as Sql);
  const sql = adapter(db);
  sql.transaction = fn => db.transaction(tx => fn(adapter(tx)));
  const snapshot = (owner: string, projects: unknown[]) => sql.query("insert into mind_snapshot(user_id,payload) values($1,$2::jsonb) on conflict(user_id) do update set payload=excluded.payload", [owner, JSON.stringify({projects})]);
  await snapshot("a", [{id:"p1"},{id:"p2"},{id:"archived",archived:true},{id:"archived-lifecycle",lifecycle:"archived"}]);
  await snapshot("b", [{id:"p1"},{id:"private"}]);
  const call = (owner: string, projectId: unknown, body: Parameters<typeof accountFileOperation>[2]) => accountFileOperation(sql, owner, {...body,projectId});
  for (const [owner, projectId, content] of [["a",null,"legacy"],["a","p1","first"],["a","p2","second"],["b","p1","third"]] as const) {
    const written = await call(owner,projectId,{operation:"write",path:"same.ts",content,expectedMissing:true});
    assert.equal(written.status,200);
    if (projectId) assert.equal(written.headers.get("X-Mind-Project"),projectId);
    assert.equal((await (await call(owner,projectId,{operation:"read",path:"same.ts"})).json()).content,content);
  }
  for (const [owner, projectId] of [["a","private"],["a","archived"],["a","archived-lifecycle"],["b","p2"]]) {
    assert.equal((await call(owner,projectId,{operation:"read",path:"same.ts"})).status,404);
    assert.equal((await call(owner,projectId,{operation:"write",path:"new.ts",content:"denied",expectedMissing:true})).status,404);
  }
  assert.equal((await call("a","../p1",{operation:"list"})).status,400);
  assert.deepEqual((await (await call("a","p1",{operation:"search",query:"second"})).json()).matches,[]);
  assert.equal((await (await call("a","p1",{operation:"list"})).json()).total,1);
  assert.equal((await call("a","p1",{operation:"write",path:"same.ts",content:"no",expectedContent:"second"})).status,409);
  assert.equal((await call("a","p1",{operation:"write",path:"same.ts",content:"updated",expectedContent:"first"})).status,200);
  assert.equal((await call("a","p1",{operation:"write",path:"taken.ts",content:"other",expectedMissing:true})).status,200);
  assert.equal((await call("a","p1",{operation:"rename",path:"same.ts",to:"taken.ts",confirm:true,expectedRevision:fileRevision("updated")})).status,409);
  assert.equal((await call("a","p1",{operation:"rename",path:"same.ts",to:"moved.ts",confirm:true,expectedRevision:fileRevision("updated")})).status,200);
  assert.equal((await call("a","p1",{operation:"delete",path:"moved.ts",confirm:true,expectedRevision:fileRevision("updated")})).status,200);
  assert.equal((await call("a","p1",{operation:"read",path:"moved.ts"})).status,404);
  assert.equal((await (await call("a","p2",{operation:"read",path:"same.ts"})).json()).content,"second");
  assert.equal((await (await call("a",null,{operation:"read",path:"same.ts"})).json()).content,"legacy");
  await snapshot("a",[{id:"p1"},{id:"p2",archived:true}]);
  assert.equal((await call("a","p2",{operation:"list"})).status,404);
  await snapshot("a",[{id:"p1"},{id:"p2"}]);
  assert.equal((await (await call("a","p2",{operation:"read",path:"same.ts"})).json()).content,"second");
});
