import assert from "node:assert/strict";import {test} from "node:test";
import type {Sql} from "../../db.ts";import {executeNexusResource} from "./nexus-resource-actions.server.ts";import type {NexusResourceCommand} from "./nexus-actions.ts";
const sql={} as Sql,owner="owner-a";const command=(action:NexusResourceCommand["action"],id:string,controlVersion:string):NexusResourceCommand=>({ownerId:owner,action,id,controlVersion,confirmation:"reviewed"});
test("provider pause preserves daily limits and rejects stale or foreign reviews",async()=>{
 let writes=0;const deps={halt:async()=>"off" as const,readPolicy:async()=>({paused:false,dailyLimit:47,revision:4,usedToday:8}),savePolicy:async(_owner:string,input:{paused:boolean;dailyLimit:number;expectedRevision:number})=>{writes++;assert.deepEqual(input,{paused:true,dailyLimit:47,expectedRevision:4});return {ok:true as const};}};
 assert.equal((await executeNexusResource(sql,"owner-b",command("pause_provider_requests","dispatch","4"),deps)).ok,false);
 assert.equal((await executeNexusResource(sql,owner,command("pause_provider_requests","dispatch","3"),deps)).ok,false);
 assert.equal((await executeNexusResource(sql,owner,command("pause_provider_requests","dispatch","4"),deps)).ok,true);assert.equal(writes,1);
 assert.equal((await executeNexusResource(sql,owner,command("resume_provider_requests","dispatch","4"),{...deps,halt:async()=>"unknown"})).ok,false);assert.equal(writes,1);
});
test("build cancellation is owner-scoped and pending cancellation is not called termination",async()=>{
 const version="2026-11-30T10:00:00.000Z",job={id:"job-a",ownerId:owner,kind:"kimi-acp",status:"running",updatedAt:version};
 let calls=0;const deps={readJob:async()=>job,cancelJob:async()=>{calls++;return {id:job.id,status:"cancel_requested"};}};
 assert.equal((await executeNexusResource(sql,owner,command("cancel_build_job",job.id,"2026-11-30T09:00:00Z"),deps)).ok,false);
 const result=await executeNexusResource(sql,owner,command("cancel_build_job",job.id,version),deps);assert.ok(result.ok);assert.match(result.message,/not yet confirmed/);assert.equal(calls,1);
});
test("browser stops use the native exact revision and refuse unconfirmed outcomes",async()=>{
 let calls=0;const deps={browser:async(_sql:Sql,_owner:string,body:Record<string,unknown>)=>{calls++;assert.deepEqual(body,{action:"stop",id:"session-a",revision:9});return {status:200,body:{session:{id:"session-a",phase:"uncertain"}}};}};
 assert.equal((await executeNexusResource(sql,owner,command("stop_browser","session-a","9"),deps)).ok,false);assert.equal(calls,1);
});
