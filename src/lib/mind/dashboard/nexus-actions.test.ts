import assert from "node:assert/strict";
import {test} from "node:test";
import {emptyWorkspace} from "../workspace.ts";
import {addAgentFromTemplate} from "../fleet.ts";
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

test("reviewed native fleet commands queue, pause, resume, and cancel a real fixture run",()=>{
 const fixture=addAgentFromTemplate(emptyWorkspace(),"Personal assistant",now);assert.ok(fixture.ok);
 const parse=(action:string,id:string,goal?:string)=>parseNexusCommand({ownerId,revision,action,id,goal,confirmation:"reviewed"})!;
 const queued=applyNexusCommand(fixture.ws,parse("queue_agent",fixture.agent.id,"List projects"),"off",now);assert.ok(queued.result.ok);assert.ok(queued.workspace);const run=queued.workspace.runs[0];assert.equal(run.state,"queued");
 const paused=applyNexusCommand(queued.workspace,parse("pause_run",run.id),"unknown",now);assert.ok(paused.result.ok);assert.ok(paused.workspace);assert.equal(paused.workspace.runs[0].state,"paused");
 assert.equal(applyNexusCommand(paused.workspace,parse("resume_run",run.id),"on",now).result.ok,false);
 const resumed=applyNexusCommand(paused.workspace,parse("resume_run",run.id),"off",now);assert.ok(resumed.result.ok);assert.ok(resumed.workspace);assert.equal(resumed.workspace.runs[0].state,"queued");
 const canceled=applyNexusCommand(resumed.workspace,parse("cancel_run",run.id),"unknown",now);assert.ok(canceled.result.ok);assert.equal(canceled.workspace?.runs[0].state,"canceled");
});

test("resource commands require their own reviewed version instead of a workspace revision",()=>{assert.equal(parseNexusCommand({ownerId,action:"pause_provider_requests",id:"dispatch",confirmation:"reviewed",revision}),null);const input=parseNexusCommand({ownerId,action:"pause_provider_requests",id:"dispatch",confirmation:"reviewed",controlVersion:"7"});assert.ok(input);assert.equal(applyNexusCommand(emptyWorkspace(),input,"off",now).result.ok,false);assert.equal(parseNexusCommand({ownerId,action:"cancel_build_job",id:"j",confirmation:"reviewed",controlVersion:"invalid"}),null);});

test("project task controls reuse dependency validation and never manufacture completion",()=>{
 const ws={...emptyWorkspace(),projects:[{id:"project:a",name:"P",description:"",createdAt:now,tasks:[{id:"one",title:"First",status:"todo" as const,dependsOn:[],updatedAt:now},{id:"two",title:"Second",status:"todo" as const,dependsOn:["one"],updatedAt:now}]}]};
 const command=(id:string)=>parseNexusCommand({ownerId,revision,id,action:"task_complete",confirmation:"reviewed"})!;
 assert.equal(applyNexusCommand(ws,command("project:a:two"),"unknown",now).result.ok,false);
 const first=applyNexusCommand(ws,command("project:a:one"),"unknown",now);assert.ok(first.result.ok&&first.workspace);
 const second=applyNexusCommand(first.workspace,command("project:a:two"),"unknown",now);assert.ok(second.result.ok);assert.match(second.result.message,/not proof/);
});
test("missed schedule review is never allowed while stopped or unverified",()=>{
 const ws=emptyWorkspace();
 for(const action of ["review_schedule_skip","review_schedule_latest"]){const cmd=parseNexusCommand({ownerId,revision,id:"absent",action,confirmation:"reviewed"})!;assert.equal(applyNexusCommand(ws,cmd,"unknown",now).result.ok,false);assert.equal(applyNexusCommand(ws,cmd,"on",now).result.ok,false);}
});
test("revoking a nonexistent approval and resuming unresolved work fail closed",()=>{
 const fixture=addAgentFromTemplate(emptyWorkspace(),"Personal assistant",now);assert.ok(fixture.ok);
 const q=applyNexusCommand(fixture.ws,parseNexusCommand({ownerId,revision,id:fixture.agent.id,action:"queue_agent",goal:"List projects",confirmation:"reviewed"})!,"off",now);assert.ok(q.workspace);
 const run=q.workspace.runs[0];const cmd=(action:string)=>parseNexusCommand({ownerId,revision,id:run.id,action,confirmation:"reviewed"})!;
 assert.equal(applyNexusCommand(q.workspace,cmd("revoke_run_approval"),"unknown",now).result.ok,false);
 const unresolved={...q.workspace,runs:[{...run,state:"paused" as const,stopDispatchOutcome:"outcome_unknown" as const}]};
 assert.equal(applyNexusCommand(unresolved,cmd("resume_run"),"off",now).result.ok,false);
});

test("reviewed schedule draft is disabled and never queues or dispatches work",()=>{
 const fixture=addAgentFromTemplate(emptyWorkspace(),"Personal assistant",now);assert.ok(fixture.ok);
 const input={ownerId,revision,id:fixture.agent.id,action:"create_schedule_draft",confirmation:"reviewed",scheduleName:"Daily review",goal:"List projects",intervalMinutes:60};
 assert.equal(parseNexusCommand({...input,intervalMinutes:1}),null);assert.equal(parseNexusCommand({...input,intervalMinutes:5.5}),null);assert.equal(parseNexusCommand({...input,scheduleName:""}),null);
 const cmd=parseNexusCommand(input)!;const result=applyNexusCommand(fixture.ws,cmd,"unknown",now);assert.ok(result.result.ok&&result.workspace);
 assert.equal(result.workspace.runs.length,0);assert.equal(result.workspace.schedules[0].enabled,false);assert.equal(result.workspace.schedules[0].nextRunAt,"2026-11-30T10:00:00.000Z");assert.equal(result.workspace.schedules[0].instruction,"List projects");assert.match(result.result.message,/disabled/);
});
test("project archive is reversible metadata only and preserves relationships",()=>{
 const ws={...emptyWorkspace(),projects:[{id:"p",name:"Project",description:"",createdAt:now,lifecycle:"active" as const}]};
 const cmd=(action:string)=>parseNexusCommand({ownerId,revision,id:"p",action,confirmation:"reviewed"})!;
 const result=applyNexusCommand(ws,cmd("archive_project"),"unknown",now);assert.ok(result.workspace);assert.equal(result.workspace.projects[0].archived,true);
 const restored=applyNexusCommand(result.workspace,cmd("restore_project"),"unknown",now);assert.ok(restored.workspace);assert.equal(restored.workspace.projects[0].archived,false);
 assert.equal(applyNexusCommand({...ws,projects:[{...ws.projects[0],lifecycle:"archived"}]},cmd("restore_project"),"off",now).result.ok,false);
});
test("privacy controls never resurrect tombstoned chat, memory or file records",()=>{
 for(const [action,id] of [["disable_chat_memory","c"],["archive_memory","m"],["exclude_file_retrieval","f"]]){
  const cmd=parseNexusCommand({ownerId,revision,id,action,confirmation:"reviewed"})!;
  assert.equal(applyNexusCommand(emptyWorkspace(),cmd,"unknown",now).result.ok,false);
 }
});
