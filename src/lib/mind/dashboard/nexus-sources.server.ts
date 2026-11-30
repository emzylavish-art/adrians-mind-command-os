import type { Sql } from "@/lib/db";
import type { NexusRecord } from "./nexus-data";
import { readUsageLedger } from "../usage-ledger.server";
import { readFinancialSnapshot } from "../financial-policy.server";
import { readDispatchPolicy } from "../dispatch-controls.server";
import { projectNexusWorkspace } from "./nexus-data";

const stamp=(v:unknown)=>{const d=v instanceof Date?v:typeof v==="string"?new Date(v):null;return d&&Number.isFinite(d.getTime())?d.toISOString():null;};
const txt=(v:unknown,max=120)=>typeof v==="string"?v.replace(/[\u0000-\u001f\u007f]/g," ").slice(0,max):"";
const state=(s:unknown):NexusRecord["state"]=>/^(running|managed|dispatching)$/.test(String(s))?"active":/^(failed|error|timeout|uncertain|cancel_requested)$/.test(String(s))?"attention":/^(completed|done|succeeded)$/.test(String(s))?"observed":"saved";
type Row={id:string;label?:string;status?:string;at?:string|Date;kind?:string;parent?:string;version?:string|number};
const rows=(data:Row[],world:string,prefix:string,name:string,href:string):NexusRecord[]=>data.map(r=>({id:prefix+r.id,world,source:"durable:"+prefix.replace(/:$/,""),name:txt(r.label)||name,state:state(r.status),detail:"Durable record · "+(txt(r.status)||"status unverified"),at:stamp(r.at),href,parent:r.parent?prefix==="pc-job:"?"device:"+r.parent:undefined:undefined}));
/** Bounded, owner-filtered read adapters. Never select secrets, prompts, shell commands or browser URLs. */
export async function readNexusSupplement(sql:Sql,owner:string,now:number,workspace?:unknown,workspaceReadable=true){
  const sources = [
    ["Durable usage ledger",async()=>{
      if(!workspaceReadable)throw Error("Privacy exclusions could not be reconciled");
      const ledger=await readUsageLedger(sql,owner,{limit:160});
      const ws=workspace&&typeof workspace==="object"&&!Array.isArray(workspace)?workspace as Record<string,unknown>:{};
      const p=projectNexusWorkspace({usage:ledger.entries,chats:ws.chats,deletedChatIds:ws.deletedChatIds},true);
      // Include only usage receipts from this projection, never duplicate chat records.
      return {records:p.records.filter(r=>r.usage).map(r=>({...r,source:"durable:usage",detail:r.detail.replace("Retained workspace receipt","Durable usage receipt")})),partial:ledger.nextOffset!==null||ledger.entries.length>p.records.filter(r=>r.usage).length};
    }],
    ["Financial policy and ledger",async()=>{
      const [financial,dispatch]=await Promise.all([readFinancialSnapshot(owner,sql,now),readDispatchPolicy(owner,sql,now)]);
      const usd=(value:number)=>Number.isFinite(value)?"$"+(value/1_000_000).toFixed(2):"Unmeasured";
      const records:NexusRecord[]=[
        {id:"finance:budget",world:"finance",name:"Accounted budget exposure",state:financial.totals.unknownCount>0?"attention":"saved",detail:"UTC day "+usd(financial.totals.dayMicros)+" · Week "+usd(financial.totals.weekMicros)+" · Month "+usd(financial.totals.monthMicros)+" · "+financial.totals.unknownCount+" uncertain operations. Reservations and actual amounts are distinct; this is not an invoice.",at:null,href:"/?section=settings&pane=usage"},
        {id:"finance:dispatch",world:"controls",name:"Provider request policy",state:dispatch.paused?"attention":"saved",detail:(dispatch.paused?"New requests paused":"Policy permits eligible requests")+" · "+dispatch.usedToday+" / "+dispatch.dailyLimit+" UTC daily request allowance; monetary policy separately enforced.",at:null,href:"/?section=settings&pane=usage",source:"durable:dispatch",dispatchPolicy:{paused:dispatch.paused,usedToday:dispatch.usedToday,dailyLimit:dispatch.dailyLimit},controlVersion:String(dispatch.revision),actions:dispatch.paused?["resume_provider_requests"]:["pause_provider_requests"]},
        ...financial.ledger.slice(0,60).map(r=>({id:"financial:"+r.id,world:"finance",source:"durable:financial",configuredProvider:txt(r.provider)||undefined,projectId:r.projectId??undefined,cost:{actualMicros:r.actualMicros??null,reservedMicros:r.reservedMicros??null,basis:txt(r.costBasis)},name:txt(r.provider)+" · "+txt(r.model),state:r.state==="unknown"?"attention" as const:r.state==="settled"?"observed" as const:"saved" as const,detail:r.state+" · Reserved "+usd(r.reservedMicros)+" · Actual "+(r.actualMicros==null?"unknown":usd(r.actualMicros))+" · "+r.costBasis,at:r.updatedAt,href:"/?section=settings&pane=usage"})),
        ...financial.approvals.slice(0,20).map(r=>({id:"financial-review:"+r.id,world:"finance",name:"Financial review · "+txt(r.provider),state:r.state==="pending"?"attention" as const:"saved" as const,detail:r.state+" · Maximum reviewed amount "+usd(r.ceilingMicros)+" · approval remains in native controls",at:null,href:"/?section=settings&pane=usage"}))
      ];
      return {records,partial:financial.incompleteHistory||financial.ledger.length>60||financial.approvals.length>20};
    }],
    ["Research and skill receipts",async()=>{
      const [reports,skills]=await Promise.all([
        sql.query<Row>("select report_id as id,case when archived then 'archived' else 'saved' end as status,updated_at as at from mind_research_report where owner_id=$1 order by updated_at desc limit 81",[owner]),
        sql.query<Row>("select execution_id as id,skill_id as label,status,created_at as at from mind_skill_execution where owner_id=$1 order by created_at desc limit 81",[owner])
      ]);
      return {records:[...rows(reports.slice(0,80),"intelligence","research:","Research report","/?section=research"),...rows(skills.slice(0,80),"connections","skill:","Skill receipt","/?section=skills")],partial:reports.length>80||skills.length>80};
    }],
    ["Paired device heartbeats",async()=>{
      const result=await sql.query<Row>("select agent_id as id, record->>'label' as label,last_seen_at as at from mind_pc_agents where owner_id=$1 order by last_seen_at desc limit 81",[owner]);
      return {records:result.slice(0,80).map(r=>{
        const at=stamp(r.at),age=at?now-Date.parse(at):Infinity;
        return {id:"device:"+r.id,world:"infrastructure",source:"durable:device",heartbeat:true,name:txt(r.label)||"Paired device",state:age>=0&&age<=60_000?"observed" as const:"unknown" as const,detail:age>=0&&age<=60_000?"Heartbeat observed within the last minute; individual capabilities unverified.":"No recent verified heartbeat.",at,href:"/?section=tools"};
      }),partial:result.length>80};
    }],
    ["Device and Build jobs",async()=>{
      const result=await sql.query<Row>("select job_id as id,agent_id as parent,status,record->>'kind' as kind,record->>'updatedAt' as version,updated_at as at from mind_pc_jobs where owner_id=$1 order by updated_at desc limit 81",[owner]);
      return {records:result.slice(0,80).flatMap(r=>rows([r],r.kind==="kimi-acp"?"build":"infrastructure","pc-job:",r.kind==="kimi-acp"?"Build job":"Device job",r.kind==="kimi-acp"?"/?section=build":"/?section=tools").map(record=>({...record,...(r.kind==="kimi-acp"&&typeof r.version==="string"&&["queued","running"].includes(r.status??"")?{controlVersion:r.version,actions:["cancel_build_job"] as const}:{})}))),partial:result.length>80};
    }],
    ["Build sessions and runtime",async()=>{
      const [sessions,runtime]=await Promise.all([
        sql.query<Row>("select id,status,updated_at as at from mind_kimi_session where user_id=$1 order by updated_at desc limit 81",[owner]),
        sql.query<Row>("select id,status,updated_at as at from mind_kimi_runtime where user_id=$1 order by updated_at desc limit 21",[owner])
      ]);
      return {records:[...rows(sessions.slice(0,80),"build","build-session:","Build session","/?section=build"),...rows(runtime.slice(0,20),"build","build-runtime:","Build runtime","/?section=build")],partial:sessions.length>80||runtime.length>20};
    }],
    ["Managed browser",async()=>{
      const result=await sql.query<Row>("select session_id::text as id,phase as status,revision as version,pending_at as at from mind_managed_browser_control where user_id=$1 order by expires_at desc limit 81",[owner]);
      return {records:result.slice(0,80).flatMap(r=>rows([r],"browser","managed-browser:","Managed browser session","/?section=settings&pane=browser").map(record=>({...record,...(r.version!==undefined&&r.status!=="closed"?{controlVersion:String(r.version),actions:r.status==="managed"?["takeover_browser","stop_browser"] as const:r.status==="manual"?["handback_browser","stop_browser"] as const:["recover_browser","stop_browser"] as const}:{})}))),partial:result.length>80};
    }],
    ["Media operations",async()=>{
      const result=await sql.query<Row>("select operation_id::text as id,state as status,model as label,updated_at as at from mind_media_jobs where owner_id=$1 and temporary=false order by updated_at desc limit 81",[owner]);
      return {records:rows(result.slice(0,80),"media","media-job:","Media job","/?section=chat"),partial:result.length>80};
    }],
  ] as const;
  const result=await Promise.allSettled(sources.map(([,run])=>run()));
  const records:NexusRecord[]=[],unavailable:string[]=[],partial:string[]=[];
  result.forEach((entry,i)=>{const name=sources[i][0];if(entry.status==="rejected")unavailable.push(name);else{records.push(...entry.value.records);if(entry.value.partial)partial.push(name);}});
  return {records,unavailable,partial};
}
