import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,writeFile,readFile,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCoding } from "./engine.mjs";
const command=fileURLToPath(new URL("./acp-fixture.mjs",import.meta.url));
test("actual ACP subprocess handshake preserves plan mode and returns completed output",async()=>{
 const root=await mkdtemp(join(tmpdir(),"adrian-acp-fixture-"));
 try{
  await writeFile(join(root,"note.txt"),"original");
  const job={id:"a".repeat(32),agentId:"b".repeat(24),kind:"kimi-acp",confirm:false,payload:{runtimeKind:"managed-hosted",projectId:"p",cwd:"project:p",mode:"plan",prompt:"fixture"}};
  const result=await runCoding(job,{root,command,bridgeFactory:async()=>({port:12345})});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.output,"ACP fixture completed");assert.equal(result.outputComplete,true);assert.equal(await readFile(join(root,"note.txt"),"utf8"),"original");
  const auto=await runCoding({...job,payload:{...job.payload,mode:"auto"}},{root,command,bridgeFactory:async()=>({port:12345})});
  assert.equal(auto.ok,true,JSON.stringify(auto));assert.equal(await readFile(join(root,"note.txt"),"utf8"),"updated");
  const incomplete=await runCoding({...job,payload:{...job.payload,prompt:"incomplete"}},{root,command,bridgeFactory:async()=>({port:12345})});
  assert.equal(incomplete.ok,false);assert.equal(incomplete.outputComplete,false);
 }finally{await rm(root,{recursive:true,force:true});}
});
