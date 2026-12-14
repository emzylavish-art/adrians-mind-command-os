import test from "node:test";
import assert from "node:assert/strict";
import { processOne,podmanArgs,workspaceKey,readConfig } from "./worker.mjs";
const config={owner:"owner",agentId:"a".repeat(24),token:"secret",image:"localhost/build@sha256:"+"f".repeat(64),state:"/tmp/adrian",origin:"https://example.com"};
const job={id:"b".repeat(32),agentId:config.agentId,kind:"kimi-acp",confirm:false,payload:{runtimeKind:"managed-hosted",projectId:"p",cwd:"project:p",mode:"auto",prompt:"Build"}};
function fixture(){
 let entry=null,status="queued",receipt,calls=0,cleaned=0;
 const journal={read:async()=>entry,write:async value=>{entry=structuredClone(value);},clear:async()=>{entry=null;}};
 const api={offer:async()=>job,status:async()=>status,accept:async(id,r)=>{assert.equal(entry.receiptId,r);assert.equal(entry.phase,"offered");receipt??=r;assert.equal(receipt,r);status="running";return {accepted:true,status};},result:async(id,r,result)=>{assert.equal(r,receipt);assert.equal(entry.phase,"result");status=result.ok?"done":"error";return {status};}};
 const execute=async()=>{assert.equal(entry.phase,"started");calls++;return {ok:true,output:"real fixture",outputComplete:true};};
 const cleanup=async()=>{cleaned++;};
 return {api,journal,execute,cleanup,calls:()=>calls,cleaned:()=>cleaned,entry:()=>entry};
}
test("worker persists delivery and result before side effects or acknowledgments",async()=>{
 const f=fixture();await processOne(config,f.api,f.journal,f.execute,f.cleanup);assert.equal(f.calls(),1);assert.equal(f.entry(),null);
});
test("lost accept acknowledgement reuses the same receipt",async()=>{
 const f=fixture(),accept=f.api.accept;let first=true;
 f.api.accept=async(...args)=>{const value=await accept(...args);if(first){first=false;throw Error("lost response");}return value;};
 await assert.rejects(processOne(config,f.api,f.journal,f.execute,f.cleanup));assert.equal(f.calls(),0);
 const receipt=f.entry().receiptId;assert.match(receipt,/^[a-f0-9]{32}$/);
 await processOne(config,f.api,f.journal,f.execute,f.cleanup);assert.equal(f.calls(),1);
});
test("restart with an uncertain execution cleans the sandbox without replay",async()=>{
 const f=fixture();await assert.rejects(processOne(config,f.api,f.journal,async()=>{throw Error("crash");},f.cleanup));assert.equal(f.entry().phase,"started");
 await processOne(config,f.api,f.journal,f.execute,f.cleanup);assert.equal(f.calls(),0);assert.equal(f.cleaned(),1);assert.equal(f.entry(),null);
});
test("lost result acknowledgment resubmits only the stored outcome",async()=>{
 const f=fixture(),result=f.api.result;let first=true;f.api.result=async(...args)=>{const r=await result(...args);if(first){first=false;throw Error("lost result");}return r;};
 await assert.rejects(processOne(config,f.api,f.journal,f.execute,f.cleanup));assert.equal(f.entry().phase,"result");
 await processOne(config,f.api,f.journal,f.execute,f.cleanup);assert.equal(f.calls(),1);assert.equal(f.entry(),null);
});
test("sandbox has no network, privilege, host credentials or mutable plan workspace",()=>{
 const args=podmanArgs(config,{...job,payload:{...job.payload,mode:"plan"}},"/state/work","/state/bridge",10001,10001);
 for(const flag of ["--network=none","--cap-drop=ALL","--security-opt=no-new-privileges","--read-only","--pull=never","--userns=keep-id","--http-proxy=false","/state/work:/workspace:ro,Z","/state/bridge:/bridge:ro,Z"])assert.ok(args.includes(flag),flag);
 assert.ok(!args.join(" ").includes(config.token));assert.ok(!args.join(" ").includes("docker.sock"));assert.notEqual(workspaceKey("owner","p"),workspaceKey("another","p"));assert.notEqual(workspaceKey("owner","p"),workspaceKey("owner","q"));
 assert.throws(()=>podmanArgs(config,job,"/state/work","/state/bridge",0,0));
});
test("configuration refuses arbitrary origins and mutable image tags",()=>{
 const env={ADRIAN_HOSTED_BUILD_OWNER_ID:config.owner,ADRIAN_HOSTED_BUILD_AGENT_ID:config.agentId,ADRIAN_HOSTED_BUILD_AGENT_TOKEN:config.token,ADRIAN_HOSTED_BUILD_IMAGE:config.image,ADRIAN_HOSTED_BUILD_STATE_DIR:config.state,ADRIAN_HOSTED_BUILD_URL:config.origin};
 assert.equal(readConfig(env).origin,config.origin);assert.throws(()=>readConfig({...env,ADRIAN_HOSTED_BUILD_IMAGE:"latest"}));assert.throws(()=>readConfig({...env,ADRIAN_HOSTED_BUILD_URL:"https://example.com/path"}));
});
