import {test} from "node:test";import assert from "node:assert/strict";
import {nexusEvidence,nexusFilter,nexusHistoryBins,nexusCoverage,nexusFreshness} from "./nexus-insights.ts";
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
