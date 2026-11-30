import assert from "node:assert/strict";
import {test} from "node:test";
import {emptyWorkspace} from "../workspace.ts";
import {parseNexusCommand,applyNexusCommand} from "./nexus-actions.ts";
const ownerId="owner-a",revision="a".repeat(64),now="2026-11-30T09:00:00Z";
test("unknown or unreviewed commands never become a mutation",()=>{
 assert.equal(parseNexusCommand({ownerId,revision,action:"delete_everything",id:"x",confirmation:"reviewed"}),null);
 assert.equal(parseNexusCommand({ownerId,revision,action:"queue_agent",id:"x",goal:"",confirmation:"reviewed"}),null);
 assert.equal(parseNexusCommand({ownerId,revision,action:"pause_run",id:"x"}),null);
 assert.equal(parseNexusCommand({ownerId,revision:"bad",action:"pause_run",id:"x",confirmation:"reviewed"}),null);
});
test("queue remains blocked without explicit authoritative stop-off or valid agent",()=>{
 const ws=emptyWorkspace();
 const input=parseNexusCommand({ownerId,revision,action:"queue_agent",id:"missing",goal:"List projects",confirmation:"reviewed"})!;
 assert.equal(applyNexusCommand(ws,input,"unknown",now).result.ok,false);
 assert.equal(applyNexusCommand(ws,input,"on",now).result.ok,false);
 assert.equal(applyNexusCommand(ws,input,"off",now).result.ok,false);
 assert.equal(ws.runs.length,0);
});
test("schedule and run controls refuse missing resources without making a new record",()=>{
 for(const action of ["pause_run","resume_run","cancel_run","disable_schedule","enable_schedule"]){
  const input=parseNexusCommand({ownerId,revision,action,id:"foreign",confirmation:"reviewed"})!;
  assert.equal(applyNexusCommand(emptyWorkspace(),input,"off",now).workspace,undefined);
 }
});
