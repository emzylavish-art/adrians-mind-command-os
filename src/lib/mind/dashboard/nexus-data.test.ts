import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {projectNexusWorkspace,makeNexusScene,nexusPath,NEXUS_LIMIT,NEXUS_WORLDS,NEXUS_REFRESH_MS,nexusHealthRuns,publicDevelopmentRecords} from "./nexus-data.ts";
test("projection excludes temporary conversations, credentials, raw messages, memory and run content",()=>{
 const input={chats:[{id:"a",title:"Project chat",messages:[{content:"DO_NOT_EXPOSE"}]},{id:"b",title:"Temporary",temporary:true}],memories:[{id:"m",scope:"global",text:"DO_NOT_EXPOSE"}],agents:[{id:"x",name:"Agent",instructions:"DO_NOT_EXPOSE"}],runs:[{id:"r",agentId:"x",state:"running",goal:"DO_NOT_EXPOSE",result:"DO_NOT_EXPOSE"}],apiKey:"DO_NOT_EXPOSE"};
 const data=projectNexusWorkspace(input,true);assert.equal(data.records.length,4);assert.ok(!JSON.stringify(data).includes("DO_NOT_EXPOSE"));assert.equal(data.records.find(r=>r.id==="run:r")?.state,"active");assert.deepEqual(nexusPath(data.records,"run:r"),["nexus","agents","agent:x","run:r"]);
});
test("no source never becomes a healthy or measured world",()=>{
 const result=projectNexusWorkspace({agents:[{id:"x",name:"X"}]},false);assert.equal(result.records.length,0);
 const scene=makeNexusScene(result.records,"nexus");assert.equal(scene.nodes.length,NEXUS_WORLDS.length+1);assert.ok(scene.nodes.every(n=>n.state==="unknown"));
});
test("world and nested record scenes use only real records and valid edge endpoints",()=>{
 const r=projectNexusWorkspace({agents:[{id:"a",name:"A"}],runs:[{id:"r",agentId:"a",state:"waiting_approval"}]},true).records;
 const world=makeNexusScene(r,"agents");assert.equal(world.nodes[0].state,"attention");assert.ok(world.links.some(l=>l.source==="agent:a"&&l.target==="run:r"));
 const child=makeNexusScene(r,"agent:a");assert.deepEqual(child.nodes.map(n=>n.id),["agent:a","run:r"]);assert.deepEqual(nexusPath(r,"removed"),["nexus"]);
});
test("bounded projection counts omitted rows, deduplicates and rejects invalid shares",()=>{
 const rows=Array.from({length:100},(_,i)=>({id:"chat-"+i,title:"Chat "+i}));const data=projectNexusWorkspace({chats:[...rows,rows[0],{id:"/unsafe",title:"Bad id"}]},true);
 assert.equal(data.totals.chat,101);assert.equal(data.records.length,NEXUS_LIMIT);assert.equal(makeNexusScene(data.records,"chat",data.totals).nodes.length,49);assert.equal(NEXUS_REFRESH_MS,20000);
});

test("real cross-world and Notion-style relationships are retained without dangling links",()=>{
 const rows=[{id:"a",world:"knowledge",name:"A",state:"saved" as const,detail:"",at:null},{id:"b",world:"knowledge",name:"B",state:"saved" as const,detail:"",at:null},{id:"c",world:"agents",name:"C",state:"saved" as const,detail:"",at:null}];
 const edges=[{source:"a",target:"b"},{source:"a",target:"c"},{source:"b",target:"missing"}];const root=makeNexusScene(rows,"nexus",{},edges);assert.ok(root.links.some(l=>l.kind==="relationship"&&l.source==="knowledge"&&l.target==="agents"));const inner=makeNexusScene(rows,"a",{},edges);assert.ok(inner.nodes.some(n=>n.id==="b"));assert.ok(inner.nodes.some(n=>n.id==="c"));assert.ok(!inner.links.some(l=>l.target==="missing"));
});

test("workflow progress is based on retained receipts, not goals or raw step results",()=>{const inventory=projectNexusWorkspace({runs:[{id:"run-a",state:"running",step:1,maxSteps:3,goal:"DO_NOT_EXPOSE",plan:[{id:"s1",tool:"list_projects",goal:"DO_NOT_EXPOSE"},{id:"s2",tool:"model",prompt:"DO_NOT_EXPOSE"},{id:"s3",tool:"unknown-secret-tool"}],stepResults:[{stepId:"s1",status:"success",output:"DO_NOT_EXPOSE"}]}]},true);const row=inventory.records[0];assert.equal(row.progress?.recorded,1);assert.equal(row.progress?.steps[1].state,"current");assert.equal(row.progress?.steps[2].label,"Workflow step");assert.ok(!JSON.stringify(inventory).includes("DO_NOT_EXPOSE"));assert.ok(!JSON.stringify(inventory).includes("unknown-secret-tool"));});

test("bounded metadata search finds older retained records without exposing content or temporary chats",()=>{const chats=Array.from({length:120},(_,i)=>({id:"chat-"+i,title:i===0?"Old unique record":"Chat "+i,updatedAt:new Date(2026,0,i+1).toISOString(),messages:[{content:"SECRET_BODY"}]}));const input={chats:[...chats,{id:"temporary",title:"Old unique record",temporary:true}]};assert.equal(projectNexusWorkspace(input,true).records.length,80);const found=projectNexusWorkspace(input,true,{query:"Old unique record"});assert.equal(found.matches,1);assert.equal(found.records[0].id,"chat:chat-0");assert.ok(!JSON.stringify(found).includes("SECRET_BODY"));const page=projectNexusWorkspace(input,true,{query:"Chat ",offset:50});assert.equal(page.records.length,50);assert.equal(page.nextOffset,100);});

test("tombstones and temporary-chat usage never reappear in overview or metadata search",()=>{
 const input={chats:[{id:"gone",title:"DELETED_RECORD"},{id:"private",temporary:true,title:"TEMP_RECORD"}],deletedChatIds:["gone"],files:[{id:"gone-file",name:"DELETED_RECORD"}],deletedFileIds:["gone-file"],memories:[{id:"gone-memory",text:"DELETED_RECORD"}],deletedMemoryIds:["gone-memory"],usage:[{id:"u1",chatId:"private",model:"TEMP_RECORD"},{id:"u2",chatId:"gone",model:"DELETED_RECORD"}]};
 assert.equal(projectNexusWorkspace(input,true).records.length,0);
 assert.equal(projectNexusWorkspace(input,true,{query:"DELETED_RECORD"}).matches,0);
});
test("unresolved operations, recovery and approval controls remain distinct from recorded completion",()=>{
 const data=projectNexusWorkspace({runs:[{id:"r",state:"paused",stopDispatchOutcome:"outcome_unknown",pendingApproval:{state:"granted",input:"DO_NOT_EXPOSE"}}],schedules:[{id:"s",enabled:false,recoveryPending:true}],recovery:[{id:"x",state:"open",action:"reconcile",message:"DO_NOT_EXPOSE"}],syncConflicts:[{id:"c",collection:"memory",local:"DO_NOT_EXPOSE",remote:"DO_NOT_EXPOSE"}]},true);
 const run=data.records.find(r=>r.id==="run:r")!;
 assert.equal(run.state,"attention");assert.ok(!run.actions?.includes("resume_run"));assert.ok(run.actions?.includes("revoke_run_approval"));assert.ok(data.records.find(r=>r.id==="schedule:s")?.actions?.includes("review_schedule_latest"));assert.ok(!JSON.stringify(data).includes("DO_NOT_EXPOSE"));
});

test("privacy controls are metadata only and disabled retrieval never offers silent reactivation",()=>{
 const data=projectNexusWorkspace({chats:[{id:"c",title:"Chat",memory:"on"}],files:[{id:"f",name:"File",retrievalDisabled:true},{id:"f2",name:"Other"}],memories:[{id:"m",scope:"global",text:"DO_NOT_EXPOSE"}]},true);
 assert.ok(data.records.find(r=>r.id==="chat:c")?.actions?.includes("disable_chat_memory"));
 assert.deepEqual(data.records.find(r=>r.id==="file:f")?.actions,[]);
 assert.ok(data.records.find(r=>r.id==="file:f2")?.actions?.includes("exclude_file_retrieval"));
 assert.ok(data.records.find(r=>r.id==="memory:m")?.actions?.includes("archive_memory"));assert.ok(!JSON.stringify(data).includes("DO_NOT_EXPOSE"));
});

test("temporary-derived records cannot appear in the dashboard or exact lookup",()=>{const ws={chats:[{id:"temp",temporary:true,title:"TEMP"}],runs:[{id:"r",chatId:"temp",state:"running"}],files:[{id:"f",sourceChatId:"temp",name:"TEMP"}],memories:[{id:"m",chatId:"temp",scope:"chat",text:"TEMP"}]};assert.equal(projectNexusWorkspace(ws,true).records.length,0);assert.equal(projectNexusWorkspace(ws,true,{query:"",exactId:"file:f"}).matches,0);});

test("structured analytics projection keeps recorded provider identity separate from selection, with valid numeric evidence only",()=>{
 const ws={chats:[{id:"c",projectId:"p",agentId:"a",title:"Chat",messages:[{content:"SECRET_TEXT"}]}],runs:[{id:"r",agentId:"a",state:"running",configuration:{chatProvider:"chosen",projectId:"p",instructions:"SECRET_TEXT"},externalOperation:{id:"op",stepId:"s",state:"succeeded",startedAt:"2026-11-30T12:00:00Z",finishedAt:"2026-11-30T12:00:01Z"},stepResults:[{stepId:"s",receipt:{provider:"actual",token:"SECRET_TEXT"},output:"SECRET_TEXT"}]}],usage:[{id:"u",chatId:"c",operationId:"op",stage:"answer",model:"model-b",requestedModel:"model-a",provider:"actual",promptTokens:0,completionTokens:-2,role:"helper",outcome:"completed",dispatched:true,at:"2026-11-30T12:00:01Z",requestId:"SECRET_TEXT"}]};
 const p=projectNexusWorkspace(ws,true),run=p.records.find(r=>r.id==="run:r")!,usage=p.records.find(r=>r.id==="usage:u")!;
 assert.equal(run.operation?.provider,"actual");assert.equal(run.configuredProvider,"chosen");assert.equal(run.projectId,"p");assert.equal(usage.projectId,"p");assert.equal(usage.agentId,"a");assert.equal(usage.usage?.inputTokens,0);assert.equal(usage.usage?.outputTokens,null);assert.equal(usage.usage?.reportedModel,"model-b");assert.ok(!JSON.stringify(p).includes("SECRET_TEXT"));
});
test("deleted-chat derived run and recovery metadata is not revived by analytical projection",()=>{const p=projectNexusWorkspace({deletedChatIds:["x"],runs:[{id:"r",chatId:"x",state:"running"}],recovery:[{id:"r2",chatId:"x",state:"open"}],usage:[{id:"u",chatId:"x"}]},true);assert.equal(p.records.length,0);});

test("aggregate health cannot reintroduce temporary or deleted-chat operations",()=>{const payload={chats:[{id:"temp",temporary:true}],deletedChatIds:["deleted"],runs:[{id:"private",temporary:true},{id:"deleted-run",chatId:"deleted"},{id:"temp-run",chatId:"temp"},{id:"valid"}]};assert.deepEqual(nexusHealthRuns(payload,[{id:"private"},{id:"deleted-run"},{id:"temp-run"},{id:"valid"}]).map(r=>r.id),["valid"]);});

test("the 18-world topology uses explicit source-defined ring assignments",()=>{
 const counts=[1,2,3].map(ring=>NEXUS_WORLDS.filter(world=>world.ring===ring).length);
 assert.deepEqual(counts,[6,6,6]);
 assert.equal(NEXUS_WORLDS.find(world=>world.id==="knowledge")?.ring,1);
 assert.equal(NEXUS_WORLDS.find(world=>world.id==="automations")?.ring,2);
 assert.equal(NEXUS_WORLDS.find(world=>world.id==="media")?.ring,3);
});

test("public development telemetry projects commits but never static bots", () => {
 const records = publicDevelopmentRecords({commits:[{sha:"a".repeat(40),subject:"Reviewed change",branch:"main",date:"2026-12-12T00:00:00.000Z"}]});
 assert.equal(records.length,1);assert.equal(records[0]?.id,"commit:"+"a".repeat(40));assert.equal(records[0]?.world,"infrastructure");
});

test("owner-facing Command Nexus does not publish the static Grok/MCP development roster", () => {
 const source=readFileSync(new URL("../../../components/mind/command-nexus.tsx",import.meta.url),"utf8");
 assert.match(source,/publicDevelopmentRecords\(publicData\)/);
 assert.doesNotMatch(source,/publicData\.bots/);
 assert.doesNotMatch(source,/constellationEdges/);
});
