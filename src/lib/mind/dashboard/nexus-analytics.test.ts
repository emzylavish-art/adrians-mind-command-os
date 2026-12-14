import assert from "node:assert/strict";import {test} from "node:test";
import {projectNexusWorkspace,NEXUS_WORLDS,type NexusRecord} from "./nexus-data.ts";
import {NEXUS_DIMENSIONS,NEXUS_METRICS,DEFAULT_ANALYSIS_FILTER,createAnalyticsContext,evaluateNexusMetrics,analyticsEdges,traceNexusDependencies,nexusFindings,analyticsTimeline,analyticsHistory,matchNexusAnalytics,nexusMetricMatrix,nexusProjection,type NexusAnalyticsInput} from "./nexus-analytics.ts";
const now=Date.parse("2026-11-30T12:00:00Z"),at=(ms:number)=>new Date(now+ms).toISOString();
const row=(id:string,world:string,extra:Partial<NexusRecord>={}):NexusRecord=>({id,world,name:id,state:"saved",detail:"",at:at(-1000),...extra});
const input=(records:NexusRecord[],extra:Partial<NexusAnalyticsInput>={}):NexusAnalyticsInput=>({records,relationships:[],selection:"nexus",filter:DEFAULT_ANALYSIS_FILTER,now,checkedAt:at(-1000),readable:true,unavailable:[],partial:[],halt:"off",totals:{},...extra});
const evals=(x:NexusAnalyticsInput)=>new Map(evaluateNexusMetrics(createAnalyticsContext(x)).map(m=>[m.id,m]));
test("all ten analytical domains are registered; registry extends to 100+ metrics without changing the engine",()=>{
 assert.equal(NEXUS_DIMENSIONS.length,10);assert.ok(NEXUS_DIMENSIONS.every(d=>NEXUS_METRICS.some(m=>m.dimension===d[0])));
 const registry=Array.from({length:120},(_,i)=>({...NEXUS_METRICS[0],id:"custom."+i}));
 assert.equal(evaluateNexusMetrics(createAnalyticsContext(input([])),registry).length,120);
 assert.throws(()=>evaluateNexusMetrics(createAnalyticsContext(input([])),[registry[0],registry[0]]),/Duplicate/);
});
test("empty or unavailable sources never become a health percentage, free cost, or zero latency",()=>{
 const m=evals(input([],{readable:false,halt:"unknown",unavailable:["workspace"]}));
 for(const key of ["reliability.rate","reliability.uptime","economics.actual","economics.input","performance.p50","security.halt"])assert.equal(m.get(key)?.value,null,key);
 assert.equal(m.get("security.halt")?.status,"unavailable");
 for(const w of NEXUS_WORLDS)assert.equal(evaluateNexusMetrics(createAnalyticsContext(input([],{selection:w.id}))).length,NEXUS_METRICS.length);
});
test("bounded receipts deduplicate operation/stage, reject invalid timing and keep unknown outcomes out of the denominator",()=>{
 const rows=projectNexusWorkspace({runs:[{id:"one",state:"completed",agentId:"a",externalOperation:{id:"op1",stepId:"s",state:"succeeded",startedAt:at(-2000),finishedAt:at(-1000)}},{id:"two",state:"failed",externalOperation:{id:"op2",stepId:"s",state:"failed",startedAt:at(-5000),finishedAt:at(-1000)}},{id:"three",state:"paused",externalOperation:{id:"op3",stepId:"s",state:"unknown",startedAt:at(-1000)}},{id:"four",state:"paused",externalOperation:{id:"op4",stepId:"s",state:"not_sent",startedAt:at(-2000),finishedAt:at(-1000)}},{id:"future",state:"completed",externalOperation:{id:"bad",state:"succeeded",startedAt:at(-1000),finishedAt:at(1000)}}]},true).records;
 const m=evals(input([...rows,row("run:duplicate","agents",{operation:rows.find(r=>r.id==="run:one")!.operation})]));
 assert.equal(m.get("reliability.rate")?.value,50);assert.equal(m.get("performance.p50")?.value,1000);assert.equal(m.get("performance.p95")?.value,null);assert.equal(m.get("security.refused")?.value,1);assert.equal(m.get("reliability.unknown")?.value,1);
});
test("usage and costs preserve true zero, missing values, units and durable dedup",()=>{
 const u={key:"same",provider:"p",requestedModel:"a",reportedModel:"b",role:"helper" as const,inputTokens:0,outputTokens:5,outcome:"completed",dispatch:"sent" as const};
 const rows=[row("usage:local","finance",{usage:{...u,outputTokens:null}}),row("usage:durable","finance",{usage:u,source:"durable:usage"}),row("usage:other","finance",{usage:{...u,key:"other",inputTokens:null,outputTokens:3,role:null}}),row("financial:one","finance",{cost:{actualMicros:1250000,reservedMicros:2000000,basis:"provider_reported"}}),row("financial:two","finance",{cost:{actualMicros:null,reservedMicros:1000000,basis:"owner_estimate"}})];
 const m=evals(input(rows));assert.equal(m.get("economics.input")?.value,0);assert.equal(m.get("economics.input")?.status,"partial");assert.equal(m.get("economics.output")?.value,8);assert.equal(m.get("economics.actual")?.value,1.25);assert.equal(m.get("economics.unknown")?.value,1);
 assert.equal(m.get("model.receipts")?.value,2);
});
test("explicit links support bounded traversal; absent targets and cycles never create invented records",()=>{
 const rows=[row("agent:a","agents"),row("run:r","agents",{parent:"agent:a",relatedIds:["run:r2","missing"]}),row("run:r2","agents",{relatedIds:["run:r"]}),row("project:p","knowledge"),row("task:p:t","knowledge",{parent:"project:p",relatedIds:["task:p:s"]}),row("task:p:s","knowledge",{parent:"project:p"})];
 const edges=analyticsEdges(rows,[]);assert.ok(edges.some(e=>e.relation==="owns_run"));assert.ok(edges.some(e=>e.relation==="task_dependency"));assert.ok(!edges.some(e=>e.source==="missing"));
 const traced=traceNexusDependencies(rows,edges,"agent:a","downstream",3,2);assert.equal(traced.nodes.length,2);assert.equal(traced.truncated,true);
 assert.equal(traceNexusDependencies(rows,edges,"foreign").nodes.length,0);
});
test("filters use recorded provider, project and agent, not requested provider for a receipt",()=>{
 const rows=[row("run:a","agents",{agentId:"a",projectId:"p",configuredProvider:"selected",operation:{id:"op",state:"succeeded",startedAt:at(-1000),finishedAt:at(0),provider:"actual"}})];
 const f={...DEFAULT_ANALYSIS_FILTER,agent:"a",project:"p",provider:"actual"};assert.equal(matchNexusAnalytics(rows[0],f),true);assert.equal(matchNexusAnalytics(rows[0],{...f,provider:"selected"}),false);assert.equal(createAnalyticsContext(input(rows,{filter:f})).rows.length,1);
});
test("findings are deterministic, bounded and evidence-backed; history excludes future timestamps",()=>{
 const rows=[row("device:old","infrastructure",{heartbeat:true,at:at(-61000)}),row("run:q","agents",{runState:"queued",createdAt:at(-901000)}),row("run:unknown","agents",{operation:{id:"unknown",state:"unknown",startedAt:at(-1000),finishedAt:null,provider:null}}),row("future","activity",{at:at(10000)})];
 const c=createAnalyticsContext(input(rows));assert.equal(nexusFindings(c).length,3);assert.ok(nexusFindings(c).every(f=>f.evidence.length&&f.rule));assert.ok(!analyticsTimeline(c).some(e=>e.recordId==="future"));assert.equal(analyticsHistory(c).sampleCount,1);
});
test("analytics scope does not claim a related entity as a descendant or use future time in windows",()=>{
 const rows=[row("agent:a","agents"),row("run:r","agents",{parent:"agent:a",relatedIds:["project:p"]}),row("project:p","knowledge")];const ctx=createAnalyticsContext(input(rows,{selection:"agent:a"}));assert.deepEqual(ctx.rows.map(r=>r.id),["agent:a","run:r"]);assert.ok(!ctx.rows.some(r=>r.id==="project:p"));
});

test("world recommendations retain all eighteen domains and entity scope uses recorded project/agent references",()=>{
 const rows=[row("agent:a","agents",{agentId:"a"}),row("usage:u","finance",{agentId:"a",projectId:"p",usage:{key:"u",channel:"chat",provider:"p",requestedModel:"a",reportedModel:"b",role:"primary",inputTokens:1,outputTokens:2,outcome:"completed",dispatch:"sent"}})];
 assert.equal(createAnalyticsContext(input(rows,{selection:"agent:a"})).rows.length,2);
 assert.equal(createAnalyticsContext(input(rows,{selection:"chat"})).rows.length,1);
 assert.equal(evals(input([],{selection:"memory"})).get("performance.p95")?.status,"not_applicable");
});

test("bounded large dataset and expandable registry retain explicit counts without unbounded traversal",()=>{
 const records=Array.from({length:5100},(_,i)=>row("record:"+i,"activity"));
 const ctx=createAnalyticsContext(input(records));assert.equal(ctx.rows.length,5000);assert.equal(ctx.coveragePartial,true);
 const metrics=Array.from({length:120},(_,i)=>({...NEXUS_METRICS[0],id:"scaled."+i}));assert.equal(evaluateNexusMetrics(ctx,metrics).length,120);
});
test("latency finding requires sufficient same-provider baseline and reports association only",()=>{
 const rows=Array.from({length:21},(_,i)=>row("run:"+i,"agents",{operation:{id:"op"+i,provider:"p",state:"succeeded",startedAt:at(-60000-i*60000-(i===0?5000:100)),finishedAt:at(-60000-i*60000)}}));
 const result=nexusFindings(createAnalyticsContext(input(rows)));assert.ok(result.some(f=>f.rule==="latency-candidate/v1"));
 assert.ok(!nexusFindings(createAnalyticsContext(input(rows.slice(0,20)))).some(f=>f.rule==="latency-candidate/v1"));
});

test("cross-domain matrix and projection use identical definitions, bounded unique scopes and never impute missing data",()=>{
 const u={key:"u",provider:"p",reportedModel:"model",requestedModel:"model",role:"primary" as const,inputTokens:0,outputTokens:8,outcome:"completed",dispatch:"sent" as const};
 const rows=[row("usage:u","finance",{usage:u})];
 const m=nexusMetricMatrix(input(rows),["finance","finance","agents","missing"],["economics.input","economics.output","performance.p95"]);
 assert.deepEqual(m.columns.map(c=>c.selection),["nexus","finance","agents"]);assert.equal(m.definitions.length,3);
 const projection=nexusProjection(m,"economics.input","economics.output");assert.equal(projection.points.length,2);assert.equal(projection.points[0].x,0);assert.equal(projection.omitted,1);
 assert.equal(nexusProjection(m,"economics.input","performance.p95").points.length,0);
 assert.equal(nexusProjection(m,"economics.input","economics.input").points.length,0);
});
