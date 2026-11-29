import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, symlink, link, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { workspaceOperation, verifySource, prepareArtifact, collectArtifact, sha } from "./workspace.mjs";
import { safeJob } from "./engine.mjs";
test("isolated workspace edits require exact reviewed revision and cannot cross symlinks or overwrite rename targets",async()=>{
 const parent=await mkdtemp(join(tmpdir(),"adrian-hosted-fixture-"));const root=join(parent,"workspace");await mkdir(root);
 try{
  const operate=(operation,args={})=>workspaceOperation(root,{operation,cwd:"project:a",...args});
  await writeFile(join(parent,"outside"),"private");await symlink(join(parent,"outside"),join(root,"escape"));
  await assert.rejects(operate("read",{path:"escape"}),/Symlinks/);
  await assert.rejects(operate("write",{path:"../outside",content:"bad",expectedMissing:true}));
  await assert.rejects(operate("write",{path:".env",content:"bad",expectedMissing:true}));
  assert.equal((await readFile(join(parent,"outside"),"utf8")),"private");
  const created=await operate("write",{path:"folder/a.txt",content:"first",expectedMissing:true});
  assert.equal(created.revision,sha("first"));
  await assert.rejects(operate("write",{path:"folder/a.txt",content:"bad",expectedContent:"wrong"}));
  const saved=await operate("write",{path:"folder/a.txt",content:"second",expectedContent:"first"});
  assert.equal(saved.before,"first");assert.equal(saved.after,"second");
  await writeFile(join(root,"target"),"other");
  await assert.rejects(operate("rename",{path:"folder/a.txt",to:"target",confirm:true,expectedRevision:saved.revision}));
  await assert.rejects(operate("delete",{path:"folder/a.txt",confirm:true,expectedRevision:"stale"}));
  await link(join(root,"target"),join(root,"linked"));
  await assert.rejects(operate("read",{path:"linked"}));
  const receipt={workspace:"worker",cwd:"project:a",policy:"saved",files:[{path:"folder/a.txt",sha256:saved.revision}]};
  assert.equal((await verifySource(root,{agentId:"worker",payload:{cwd:"project:a",sourceReceipt:receipt}})).fileCount,1);
  await writeFile(join(root,"folder","a.txt"),"changed");
  await assert.rejects(verifySource(root,{agentId:"worker",payload:{cwd:"project:a",sourceReceipt:receipt}}));
  await prepareArtifact(root,"result.pdf");await mkdir(join(root,"artifacts"));await writeFile(join(root,"artifacts","result.pdf"),"fixture");
  assert.equal((await collectArtifact(root,"result.pdf")).sha256,sha("fixture"));
  await assert.rejects(prepareArtifact(root,"result.pdf"));
 }finally{await rm(parent,{recursive:true,force:true});}
});
test("container accepts only the configured project job and no host shell",()=>{
 const job={id:"a".repeat(32),agentId:"b".repeat(24),confirm:false,kind:"kimi-acp",payload:{runtimeKind:"managed-hosted",projectId:"a",cwd:"project:a",mode:"auto",prompt:"fixture"}};
 assert.ok(safeJob(job));assert.ok(!safeJob({...job,kind:"shell"}));assert.ok(!safeJob({...job,payload:{...job.payload,cwd:"/etc"}}));assert.ok(!safeJob({...job,payload:{...job.payload,mode:"yolo"}}));
});
