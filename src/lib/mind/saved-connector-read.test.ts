import assert from "node:assert/strict";
import test from "node:test";
import {runSavedRead} from "./saved-connector-read.server.ts";
import {savedReadIntent} from "./operator-tools.ts";
import type {PublicConnection} from "./custom-connection.ts";
const row:PublicConnection={id:"saved-http",label:"Fixture API",kind:"http",host:"publisher.example",method:"GET",auth:"none",hasToken:false,state:"unchecked",error:"",enabled:true,revision:"a".repeat(64),operations:[{name:"request",description:"Read status",compatible:true,inputSchema:{type:"object",properties:{},required:[]}}]};
test("saved connector runtime uses exact owner registry selection and definition revision",async()=>{
 const action=savedReadIntent("call tool request on Fixture API");assert.ok(action);
 let called=0;
 const result=await runSavedRead(action,{allowed:async()=>true,list:async()=>[row],run:async request=>{called++;assert.equal(request.id,row.id);assert.equal(request.expectedRevision,row.revision);assert.equal(request.operation,"request");return {ok:true,text:"Fixture data"};}});
 assert.equal(result.ok,true);assert.equal(called,1);
});
test("ambiguous or consequential operations and cancellation never invoke the transport",async()=>{
 const action=savedReadIntent("call tool request on Fixture API");assert.ok(action);
 const run=async()=>{throw Error("must not call")};
 for(const rows of [[row,{...row,id:"other"}],[{...row,method:"POST" as const}],[{...row,kind:"mcp" as const,method:"MCP" as const}]]){
  assert.equal((await runSavedRead(action,{allowed:async()=>true,list:async()=>rows,run})).ok,false);
 }
 const controller=new AbortController();controller.abort();
 assert.equal((await runSavedRead(action,{allowed:async()=>true,list:async()=>[row],run},controller.signal)).ok,false);
 const discovery=savedReadIntent("Find connected tools for Fixture");assert.ok(discovery);
 const result=await runSavedRead(discovery,{allowed:async()=>true,list:async()=>[row],run});
 assert.equal(result.ok,true);assert.match(result.text,/No external tool was called/);
});

test("completed transport does not disclose results after access loss, abort, or saved revision change",async()=>{
 const action=savedReadIntent("call tool request on Fixture API");assert.ok(action);
 for(const scenario of ["revoked","cancelled","disabled","replaced","removed"]){
  let permitted=true,calls=0,rows:PublicConnection[]=[row];
  const controller=new AbortController();
  const result=await runSavedRead(action,{
   allowed:async()=>permitted,
   list:async()=>rows,
   run:async()=>{
    calls++;
    if(scenario==="revoked")permitted=false;
    if(scenario==="cancelled")controller.abort();
    if(scenario==="disabled")rows=[{...row,enabled:false}];
    if(scenario==="replaced")rows=[{...row,revision:"b".repeat(64)}];
    if(scenario==="removed")rows=[];
    return {ok:true,text:"PRIVATE FIXTURE DATA"};
   }
  },controller.signal);
  assert.equal(calls,1,scenario);assert.equal(result.ok,false,scenario);
  assert.doesNotMatch(result.text,/PRIVATE FIXTURE DATA/);
  assert.match(result.text,/No automatic retry/);
 }
});
