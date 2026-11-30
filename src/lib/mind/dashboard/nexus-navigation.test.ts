import assert from "node:assert/strict";import {test} from "node:test";
import {normalizeNexusView,nexusViewStorageKey,advanceNexusTrail,unavailableSelection} from "./nexus-navigation.ts";
test("restored state is scoped to a verified login instance and rejects unrecognized values",()=>{
 assert.equal(nexusViewStorageKey("a",null),null);assert.notEqual(nexusViewStorageKey("a","session:1"),nexusViewStorageKey("a","session:2"));
 const result=normalizeNexusView({trail:["nexus","garbage","agents","run:one","run:one","https://evil.invalid"],graphics:false,support:false,favorites:["agents","agents","unknown","knowledge"]});
 assert.deepEqual(result,{trail:["nexus","agents","run:one"],graphics:false,support:false,favorites:["agents","knowledge"]});
});
test("search jumps insert a canonical domain and preserve back history",()=>{
 assert.deepEqual(advanceNexusTrail(["nexus"],["nexus","agents","agent:1","run:2"]),["nexus","agents","agent:1","run:2"]);
 assert.deepEqual(advanceNexusTrail(["nexus","agents","agent:1"],["nexus","knowledge","project:p"]),["nexus","agents","agent:1","knowledge","project:p"]);
 assert.deepEqual(advanceNexusTrail(["nexus","agents","agent:1"],["nexus","agents"]),["nexus","agents"]);
});
test("missing selection preserves position but never retains old private metadata or actions",()=>{
 const missing=unavailableSelection(["nexus","agents","run:old"],[]);assert.equal(missing?.name,"Record unavailable");assert.equal(missing?.world,"agents");assert.deepEqual(missing?.actions,[]);
 assert.equal(unavailableSelection(["nexus","agents"],[]),null);
 assert.equal(unavailableSelection(["nexus","agents","run:old"],[{id:"run:old",world:"agents",name:"Fresh",state:"saved",detail:"",at:null}]),null);
});

test("long navigation trails retain their newest target and the correct domain",()=>{
 let trail=["nexus","agents"];
 for(let i=0;i<40;i++)trail=advanceNexusTrail(trail,["nexus","agents","agent:"+i]);
 assert.equal(trail.at(-1),"agent:39");assert.ok(trail.includes("agents"));assert.ok(trail.length<=21);
 const cross=advanceNexusTrail(["nexus","agents","agent:a","knowledge","project:p"],["nexus","agents","agent:b"]);
 assert.deepEqual(cross,["nexus","agents","agent:b"]);
});
