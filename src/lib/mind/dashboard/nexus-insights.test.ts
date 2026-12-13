import {test} from "node:test";import assert from "node:assert/strict";
import {nexusEvidence,nexusFilter,nexusHistoryBins,nexusCoverage,nexusFreshness,nexusQueueSummary} from "./nexus-insights.ts";
import {makeNexusScene} from "./nexus-data.ts";
test("evidence counters never imply health for absent records",()=>{assert.equal(nexusEvidence([]).observed,0);assert.equal(nexusEvidence([{id:"x",world:"agents",name:"Unknown",state:"unknown",detail:"",at:null}]).unknown,1);});
test("filter retains core and removes dangling links",()=>{const scene=makeNexusScene([{id:"x",world:"agents",name:"X",state:"attention",detail:"",at:null}],"nexus");const filtered=nexusFilter(scene,"attention");assert.deepEqual(filtered.nodes.map(n=>n.id),["nexus","agents"]);assert.equal(filtered.links.length,1);});
test("history charts only valid retained timestamps in the declared window",()=>{const end="2026-11-30T12:00:00Z";const r=nexusHistoryBins([{at:end,state:"succeeded"},{at:"2026-11-30T03:00:00Z",state:"failed"},{at:"invalid",state:"succeeded"},{at:"2026-11-28T03:00:00Z",state:"succeeded"}],end);assert.equal(r.total,2);assert.equal(r.bins[7].acknowledged,1);assert.equal(nexusHistoryBins([],undefined).total,0);});

test("coverage distinguishes observed evidence, saved rows and unavailable or omitted records",()=>{
 const coverage=nexusCoverage([{id:"a",world:"agents",name:"A",state:"saved",detail:"",at:null},{id:"b",world:"agents",name:"B",state:"attention",detail:"",at:null}],["agents","voice"],{agents:12});
 assert.deepEqual(coverage[0],{world:"agents",loaded:2,known:12,observed:0,active:0,attention:1,saved:1,unknown:0});
 assert.equal(coverage[1].known,0);assert.equal(coverage[1].observed,0);
});
test("freshness never infers that a missing or future timestamp is live",()=>{
 const now=Date.parse("2026-11-30T12:00:00Z");assert.equal(nexusFreshness(null,now),"unmeasured");assert.equal(nexusFreshness("2026-11-30T12:00:01Z",now),"unmeasured");assert.equal(nexusFreshness("2026-11-30T11:59:55Z",now),"recent");assert.equal(nexusFreshness("2026-11-30T11:57:00Z",now),"stale");
});

test("queue summary distinguishes unresolved work from running work and due dates from execution",()=>{const rows=[{id:"run:a",world:"agents",name:"A",state:"active" as const,detail:"",at:null,runState:"running"},{id:"run:b",world:"agents",name:"B",state:"attention" as const,detail:"",at:null,runState:"paused"},{id:"schedule:s",world:"automations",name:"S",state:"saved" as const,detail:"",at:null,schedule:{enabled:true,dueAt:"2026-11-30T12:00:00Z",review:false,environment:"device"}}];const result=nexusQueueSummary(rows);assert.equal(result.categories.running,1);assert.equal(result.categories.review,1);assert.equal(result.schedules.enabled,1);assert.equal(result.schedules.upcoming[0].id,"schedule:s");});

test("history chart windows filter retained operations to 6h, 12h and 24h",()=>{
 const end="2026-11-30T12:00:00Z";
 const history=[{at:"2026-11-30T10:00:00Z",state:"succeeded"},{at:"2026-11-30T05:00:00Z",state:"failed"},{at:"2026-11-29T15:00:00Z",state:"unknown"}];
 assert.equal(nexusHistoryBins(history,end,6).total,1);
 assert.equal(nexusHistoryBins(history,end,12).total,2);
 assert.equal(nexusHistoryBins(history,end,24).total,3);
});
