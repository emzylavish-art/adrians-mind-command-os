import { replaceControlChars } from "../control-chars.ts";
/** Owner-scoped, bounded, content-free projection for Command Nexus. */
import type { NexusAction } from "./nexus-actions.ts";
export type NexusState = "observed" | "active" | "attention" | "unavailable" | "unknown" | "saved";
export type NexusProgress = {position:number;total:number;recorded:number;steps:readonly {label:string;state:"recorded"|"current"|"unrecorded"}[]};
export type NexusUsageEvidence={key:string;channel?:string|null;provider:string|null;reportedModel:string|null;requestedModel:string|null;role:"primary"|"helper"|null;inputTokens:number|null;outputTokens:number|null;outcome:string|null;dispatch:"sent"|"not_sent"|"unknown"};
export type NexusOperationEvidence={id:string;state:string;startedAt:string;finishedAt:string|null;provider:string|null};
export type NexusRecord = { id: string; world: string; name: string; state: NexusState; detail: string; at: string | null; href?: string; parent?: string; actions?: readonly NexusAction[]; controlVersion?:string; progress?:NexusProgress; facts?:readonly {label:string;value:string}[]; relatedIds?:readonly string[]; capabilities?:readonly string[]; runState?:string; source?:string; projectId?:string; agentId?:string; configuredProvider?:string; recordedProvider?:string; approvalState?:string; verificationState?:string; usage?:NexusUsageEvidence; operation?:NexusOperationEvidence; createdAt?:string|null; cost?:{actualMicros:number|null;reservedMicros:number|null;basis:string}; dispatchPolicy?:{paused:boolean;usedToday:number;dailyLimit:number}; heartbeat?:boolean; schedule?:{enabled:boolean;dueAt:string|null;review:boolean;environment:string} };
export type NexusInventory = { records: NexusRecord[]; totals: Record<string, number>; readable: boolean; matches?:number; nextOffset?:number|null };
export type NexusMetadataQuery={query:string;offset?:number;exactId?:string};
export type NexusWorld = { id: string; name: string; description: string; ring: 1 | 2 | 3; href?: string; color: string };
export const NEXUS_WORLDS: readonly NexusWorld[] = [
  { id: "agents", ring: 1, name: "Agents", description: "Saved bots, delegated runs and execution evidence", href: "/?section=agents", color: "#b49aff" },
  { id: "models", ring: 1, name: "AI models", description: "Provider configuration and recorded model operations", href: "/?section=connected#owner-api-connect", color: "#7da8ff" },
  { id: "connections", ring: 1, name: "Integrations", description: "OAuth grants, plugins, MCP and custom tools", href: "/?section=connected", color: "#61bbff" },
  { id: "knowledge", ring: 1, name: "Knowledge", description: "Notion pages, projects and library records", href: "/?section=projects", color: "#65c7e0" },
  { id: "chat", ring: 1, name: "Chat", description: "Retained conversations, not their private messages", href: "/?section=chat", color: "#8daaff" },
  { id: "memory", ring: 1, name: "Memory", description: "Saved memory metadata and review scope", href: "/?section=memory", color: "#b7a5ef" },
  { id: "automations", ring: 2, name: "Automations", description: "Scheduled jobs and the worker's observed state", href: "/?section=scheduled", color: "#f2bc70" },
  { id: "build", ring: 2, name: "Build", description: "Build execution receipts; open the native workspace for jobs", href: "/?section=build", color: "#69d5cd" },
  { id: "voice", ring: 2, name: "Voice", description: "Recorded speech operations; microphone readiness is device-specific", href: "/?section=settings&pane=voice", color: "#d79de9" },
  { id: "browser", ring: 2, name: "Browser", description: "Saved browser session records; not a live browser screenshot", href: "/?section=settings&pane=browser", color: "#73b6f5" },
  { id: "intelligence", ring: 2, name: "Intelligence", description: "Orchestration and research evidence", href: "/?section=code", color: "#9c93f3" },
  { id: "trading", ring: 2, name: "Trading", description: "Paper-trading workspace; private desk authentication is separate and market/trade data is not inferred", href: "/?section=trading", color: "#5ad8af" },
  { id: "media", ring: 3, name: "Media", description: "Saved image and video operation receipts; open Chat for creation controls", href: "/?section=chat", color: "#b9a2f9" },
  { id: "social", ring: 3, name: "Social", description: "Social workspace access; publication must be independently verified", href: "/?section=social", color: "#edabce" },
  { id: "finance", ring: 3, name: "Usage & spend", description: "Recorded usage; unmeasured costs must remain unknown", href: "/?section=settings&pane=usage", color: "#e9c67b" },
  { id: "infrastructure", ring: 3, name: "Infrastructure", description: "Storage, deployment revision and development activity", color: "#9ba8c4" },
  { id: "activity", ring: 3, name: "Activity", description: "Retained operation and audit evidence", href: "/?section=activity", color: "#94c5e9" },
  { id: "controls", ring: 3, name: "Safety & controls", description: "Authoritative emergency control and native safety settings", href: "/?section=settings&pane=safety", color: "#fb8d9c" },
];
export const NEXUS_LIMIT = 80;
export const NEXUS_REFRESH_MS = 20_000;
export const NEXUS_INVALIDATE = "adrian:nexus-invalidate";
const object = (input: unknown): Record<string, unknown> | null => input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
const string = (value: unknown, max = 120) => typeof value === "string" ? replaceControlChars(value, " ").slice(0, max) : "";
const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const stateFor = (value: unknown): NexusState => {
  if (typeof value !== "string"||/^(unknown|unconfirmed|unverified|uncertain|rejected_before_dispatch|not_sent)$/.test(value)) return "unknown";
  if (/^(running|dispatching)$/.test(value)) return "active";
  if (/^(failed|error|waiting_approval|waiting_external|cancel_requested|not_met|blocked|needs_attention|expired|timeout)$/.test(value)) return "attention";
  if (/^(completed|succeeded|verified|observed)$/.test(value)) return "observed";
  if (/^(unavailable|offline)$/.test(value)) return "unavailable";
  return "saved";
};
const numericCount=(v:unknown):number|null=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:null;
const identifier=(v:unknown)=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(v)?v:undefined;
function usageEvidence(r:Record<string,unknown>,id:string):NexusUsageEvidence{
 const operation=identifier(r.operationId),stage=identifier(r.stage),role=r.role==="primary"||r.role==="helper"?r.role:null;
 return {key:JSON.stringify(operation&&(role!=="helper"||stage)?[operation,stage??"answer"]:[id]),channel:identifier(r.channel)??null,provider:identifier(r.provider)??null,reportedModel:identifier(r.model)??null,requestedModel:identifier(r.requestedModel)??null,role,inputTokens:numericCount(r.promptTokens),outputTokens:numericCount(r.completionTokens),outcome:identifier(r.outcome)??null,dispatch:r.providerDispatch==="sent"||r.dispatched===true?"sent":r.providerDispatch==="not_sent"||r.outcome==="rejected_before_dispatch"?"not_sent":"unknown"};
}
function operationEvidence(r:Record<string,unknown>):NexusOperationEvidence|undefined{
 const op=object(r.externalOperation),id=identifier(op?.id),startedAt=date(op?.startedAt),state=identifier(op?.state);if(!op||!id||!startedAt||!state||!["dispatching","succeeded","failed","unknown","not_sent"].includes(state))return;
 const step=Array.isArray(r.stepResults)?r.stepResults.map(object).find(row=>row?.stepId===op.stepId):null;
 return {id,state,startedAt,finishedAt:date(op.finishedAt),provider:identifier(object(step?.receipt)?.provider)??null};
}
const share = (section: string, key: string, id: string) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(id) ? "/?section=" + section + "&" + key + "=" + encodeURIComponent(id) : "/?section=" + section;

const KNOWN_TOOLS:Record<string,string>={list_projects:"Read projects",list_chats:"Read conversations",search_notes:"Search saved notes",web_search:"Web search",browser:"Browser",gmail_read:"Read mail",gmail_send:"Send mail",model:"Model request",delegate:"Delegation"};
/** Expose only approved tool labels, numeric progress and receipt presence. No goals, prompts or results. */
export function nexusRunProgress(row:Record<string,unknown>):NexusProgress|undefined {
 const raw=Array.isArray(row.plan)?row.plan.slice(0,24):[];
 const position=typeof row.step==="number"&&Number.isInteger(row.step)&&row.step>=0?row.step:0;
 const total=raw.length|| (typeof row.maxSteps==="number"&&Number.isInteger(row.maxSteps)&&row.maxSteps>0?Math.min(24,row.maxSteps):0);
 if(!total)return;
 const receipts=new Set((Array.isArray(row.stepResults)?row.stepResults:[]).flatMap(item=>{const r=object(item);return r&&(r.status==="success"||r.status==="empty")&&typeof r.stepId==="string"?[r.stepId]:[];}));
 const steps=raw.map((item,i)=>{const step=object(item);const label=typeof step?.tool==="string"?KNOWN_TOOLS[step.tool]??"Workflow step":"Workflow step";
   return {label,state:typeof step?.id==="string"&&receipts.has(step.id)?"recorded" as const:i===position&&["queued","running","waiting_approval","waiting_external"].includes(String(row.state))?"current" as const:"unrecorded" as const};});
 return {position:Math.min(total,position),total,recorded:steps.filter(s=>s.state==="recorded").length,steps};
}

const knownCapabilities=(raw:unknown)=>Array.isArray(raw)?[...new Set(raw.flatMap(tool=>typeof tool==="string"&&Object.hasOwn(KNOWN_TOOLS,tool)?[KNOWN_TOOLS[tool]]:[]))]:[];
function unresolvedRun(r:Record<string,unknown>){return r.stopDispatchOutcome==="outcome_unknown"||["dispatching","unknown"].includes(String(object(r.externalOperation)?.state))||["claimed","uncertain"].includes(String(object(r.modelOperation)?.state));}
function runActions(r:Record<string,unknown>):NexusAction[]{
 const state=String(r.state),actions:NexusAction[]=[];
 if(["completed","failed","canceled"].includes(state))return actions;
 if(["paused","waiting_external"].includes(state)&&!unresolvedRun(r))actions.push("resume_run");
 if(["running","queued","waiting_approval"].includes(state))actions.push("pause_run");
 if(["paused","waiting_external","running","queued","waiting_approval"].includes(state))actions.push("cancel_run");
 if(["requested","granted"].includes(String(object(r.pendingApproval)?.state)))actions.push("revoke_run_approval");
 return actions;
}
/** Never return message bodies, memory text, credentials, run goals/results, URLs or raw workspace data. */
export function projectNexusWorkspace(input: unknown, readable: boolean, search?:NexusMetadataQuery): NexusInventory {
  const ws = object(input);
  const inventory: NexusInventory = { records: [], totals: {}, readable };
  if (!readable) return inventory;
  const byWorld = new Map<string, NexusRecord[]>();
  const seen = new Set<string>();
  function add(record: NexusRecord) {
    if (seen.has(record.id)) return;
    seen.add(record.id);
    inventory.totals[record.world] = (inventory.totals[record.world] ?? 0) + 1;
    const rows = byWorld.get(record.world) ?? [];
    rows.push(record); byWorld.set(record.world, rows);
  }
  const deletedByCollection:Record<string,Set<string>>={chats:new Set(Array.isArray(ws?.deletedChatIds)?ws.deletedChatIds.filter((v):v is string=>typeof v==="string"):[]),memories:new Set(Array.isArray(ws?.deletedMemoryIds)?ws.deletedMemoryIds.filter((v):v is string=>typeof v==="string"):[]),files:new Set(Array.isArray(ws?.deletedFileIds)?ws.deletedFileIds.filter((v):v is string=>typeof v==="string"):[])};
  const temporaryIds=new Set(Array.isArray(ws?.chats)?ws.chats.flatMap(v=>{const r=object(v);return r?.temporary===true&&typeof r.id==="string"?[r.id]:[];}):[]);
  const excludedChats=new Set([...temporaryIds,...deletedByCollection.chats]);
  const chats=new Map((Array.isArray(ws?.chats)?ws.chats:[]).flatMap(v=>{const r=object(v);const id=identifier(r?.id);return r&&id&&!excludedChats.has(id)?[[id,r] as const]:[];}));
  function collection(key: string, fn: (r: Record<string, unknown>, id: string) => NexusRecord | null) {
    const list = ws?.[key];
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const row = object(item); if (!row) continue;
      const id = string(row.id, 160); if (!id||deletedByCollection[key]?.has(id)) continue;
      if(row.temporary===true||typeof row.chatId==="string"&&excludedChats.has(row.chatId)||typeof row.sourceChatId==="string"&&excludedChats.has(row.sourceChatId))continue;
      const record = fn(row, id); if(record){const chat=typeof row.chatId==="string"?chats.get(row.chatId):undefined;
        add({...record,source:"workspace:"+key,projectId:record.projectId??identifier(row.projectId)??identifier(object(row.definition)?.projectId)??identifier(object(row.configuration)?.projectId)??identifier(chat?.projectId),agentId:key==="agents"?identifier(id):identifier(row.agentId)??identifier(chat?.agentId),createdAt:date(row.createdAt)});
      }
    }
  }
  collection("agents", (r,id) => ({ id: "agent:"+id, world:"agents", name:string(r.name)||"Saved agent", state:"saved", detail:r.archived===true?"Archived agent":"Saved agent definition; execution shown separately", actions:r.archived===true?[]:["queue_agent","create_schedule_draft"], configuredProvider:identifier(r.chatProvider),capabilities:knownCapabilities(r.tools),facts:[{label:"Role",value:string(r.role)||"Not recorded"},{label:"Saved tool permissions",value:String(knownCapabilities(r.tools).length)},{label:"Approval mode",value:r.approval==="automatic"?"Automatic within existing policy":r.approval==="ask"?"Ask":"Not recorded"},{label:"Selected provider",value:string(r.chatProvider)||"Not recorded"}], at:date(r.updatedAt), href:share("agents","bot",id),parent:typeof r.projectId==="string"?"project:"+r.projectId:undefined }));
  collection("runs", (r,id) => r.temporary===true||typeof r.chatId==="string"&&temporaryIds.has(r.chatId)?null:({ id:"run:"+id, world:"agents", name:"Run · "+(string(r.state)||"unknown"),runState:string(r.state)||"unknown",approvalState:identifier(object(r.pendingApproval)?.state),verificationState:identifier(object(r.verification)?.state),operation:operationEvidence(r),configuredProvider:identifier(object(r.configuration)?.chatProvider)??identifier(object(r.execution)?.provider), state:unresolvedRun(r)?"attention":stateFor(r.state), detail:(unresolvedRun(r)?"Prior dispatch outcome unresolved · ":"")+"Recorded state: "+(string(r.state)||"unavailable")+(Number.isInteger(r.step)&&Number.isInteger(r.maxSteps)?" · Step "+r.step+" / "+r.maxSteps:"")+". Completion is not objective verification.", progress:nexusRunProgress(r),facts:[{label:"Run state",value:string(r.state)||"Unknown"},{label:"Objective verification",value:string(object(r.verification)?.state)||"Unverified"},{label:"Pending approval",value:string(object(r.pendingApproval)?.state)||"None recorded"},{label:"Dispatch outcome",value:unresolvedRun(r)?"Unresolved":string(object(r.externalOperation)?.state)||"Not recorded"}], at:date(r.updatedAt), href:"/?section=runs", actions:runActions(r),relatedIds:[...(typeof r.parentId==="string"?["run:"+r.parentId]:[]),...(typeof r.scheduleId==="string"?["schedule:"+r.scheduleId]:[]),...(typeof r.chatId==="string"&&!temporaryIds.has(r.chatId)?["chat:"+r.chatId]:[])], parent:typeof r.agentId==="string"?"agent:"+r.agentId:undefined }));
  collection("chats", (r,id) => r.temporary===true ? null : ({ id:"chat:"+id,world:"chat",name:string(r.title)||"Conversation",state:"saved",detail:r.archived===true?"Archived conversation":"Retained conversation metadata",at:date(r.updatedAt),href:share("chat","chat",id),actions:r.memory==="on"?["disable_chat_memory"]:[],facts:[{label:"Chat memory",value:r.memory==="on"?"On":r.memory==="off"?"Off":"Not recorded"},{label:"Archive",value:r.archived===true?"Archived":"Retained"}],parent:typeof r.agentId==="string"?"agent:"+r.agentId:typeof r.projectId==="string"?"project:"+r.projectId:undefined }));
  collection("projects",(r,id)=>{
    if(Array.isArray(r.tasks))for(const item of r.tasks){const task=object(item);const tid=string(task?.id,120);if(!task||!tid)continue;add({id:"task:"+id+":"+tid,world:"knowledge",name:string(task.title)||"Project task",state:task.status==="done"?"observed":task.status==="doing"?"active":"saved",detail:"Saved project task · "+(string(task.status)||"unknown"),at:date(task.updatedAt),href:share("projects","project",id),parent:"project:"+id,projectId:identifier(id),source:"workspace:projectTasks",relatedIds:Array.isArray(task.dependsOn)?task.dependsOn.filter((v):v is string=>typeof v==="string").slice(0,24).map(dep=>"task:"+id+":"+dep):[],actions:r.archived===true||r.lifecycle==="archived"?[]:task.status==="done"?["task_reopen"]:task.status==="doing"?["task_complete","task_reopen"]:["task_start","task_complete"]});}
    return {id:"project:"+id,world:"knowledge",name:string(r.name)||"Project",projectId:identifier(id),state:"saved",detail:"Project · "+(r.archived===true?"archived":string(r.lifecycle)||"saved"),at:date(r.updatedAt),href:share("projects","project",id),actions:r.lifecycle==="archived"?[]:r.archived===true?["restore_project"]:["archive_project"],facts:[{label:"Saved tasks",value:String(Array.isArray(r.tasks)?r.tasks.length:0)},{label:"Archive",value:r.archived===true?"Archived":"Retained"}]};
  });
  collection("files",(r,id)=>r.temporary===true||typeof r.sourceChatId==="string"&&temporaryIds.has(r.sourceChatId)?null:({id:"file:"+id,world:"knowledge",name:string(r.name)||"Library file",state:"saved",detail:r.archived===true?"Archived library record":r.retrievalDisabled===true?"Library metadata · excluded from future retrieval":"Library metadata",at:date(r.updatedAt??r.createdAt),href:share("files","file",id),actions:r.archived===true||r.retrievalDisabled===true?[]:["exclude_file_retrieval"],facts:[{label:"Future retrieval",value:r.archived===true||r.retrievalDisabled===true?"Excluded":"Eligible within existing context policy"}],parent:typeof r.projectId==="string"?"project:"+r.projectId:undefined}));
  collection("memories",(r,id)=>r.temporary===true||typeof r.chatId==="string"&&temporaryIds.has(r.chatId)?null:({id:"memory:"+id,world:"memory",name:"Memory · "+(string(r.scope)||"unknown scope"),state:"saved",detail:(r.archived===true?"Archived":"Retained")+" · "+(string(r.authority)||"authority not recorded"),at:date(r.updatedAt),href:"/?section=memory",actions:r.archived===true?[]:["archive_memory"],facts:[{label:"Scope",value:string(r.scope)||"Unknown"},{label:"Authority",value:string(r.authority)||"Unreviewed"},{label:"Archive",value:r.archived===true?"Archived":"Retained"}],parent:r.scope==="project"&&typeof r.projectId==="string"?"project:"+r.projectId:r.scope==="chat"&&typeof r.chatId==="string"&&!temporaryIds.has(r.chatId)?"chat:"+r.chatId:undefined}));
  collection("schedules",(r,id)=>({id:"schedule:"+id,world:"automations",name:string(r.name)||"Scheduled job",schedule:{enabled:r.enabled===true,dueAt:date(r.nextRunAt),review:r.recoveryPending===true,environment:string(r.executionEnvironment)||string(r.executionTarget)||"Unrecorded"},state:r.lastStatus==="failed"||r.recoveryPending===true?"attention":"saved",detail:(r.recoveryPending===true?"Missed occurrence requires review · ":"")+(r.enabled===true?"Enabled":"Disabled")+(date(r.nextRunAt)?" · Next recorded due: "+date(r.nextRunAt):"")+"; worker execution is separate.",at:date(r.lastRunAt),href:"/?section=scheduled",actions:r.recoveryPending===true?["review_schedule_skip","review_schedule_latest",...(r.enabled===true?["disable_schedule" as const]:[])]:r.enabled===true?["disable_schedule"]:["enable_schedule"],parent:typeof r.agentId==="string"?"agent:"+r.agentId:undefined,facts:[{label:"Schedule",value:r.enabled===true?"Enabled":"Disabled"},{label:"Execution target",value:string(r.executionEnvironment)||string(r.executionTarget)||"Not recorded"},{label:"Time zone",value:string(r.timeZone)||"Not recorded"},{label:"Missed work",value:r.recoveryPending===true?"Review required":typeof r.missedOccurrences==="number"?String(r.missedOccurrences):typeof r.missedCount==="number"?String(r.missedCount):"Not recorded"}]}));
  collection("browserSessions",(r,id)=>({id:"browser:"+id,world:"browser",name:"Browser session",state:stateFor(r.status),detail:"Last recorded state: "+(string(r.status)||"unknown")+"; not a live session check.",at:date(r.updatedAt),href:"/?section=settings&pane=browser"}));
  collection("deployments",(r,id)=>({id:"deployment:"+id,world:"infrastructure",name:"Agent deployment",state:r.state==="external-required"?"attention":"saved",detail:"Recorded target: "+(string(r.target)||"unknown")+" · "+(string(r.state)||"unverified"),at:date(r.heartbeatAt),href:"/?section=agents",parent:typeof r.agentId==="string"?"agent:"+r.agentId:undefined}));
  collection("connections",(r,id)=>({id:"saved-model:"+id,world:"models",name:string(r.label)||string(r.provider)||"Model",configuredProvider:identifier(r.provider),state:"saved",detail:"Workspace configuration: "+(string(r.status)||"unverified"),at:null,href:"/?section=connected#owner-api-connect"}));
  collection("usage",(r,id)=>{
    if(r.temporary===true||typeof r.chatId==="string"&&(temporaryIds.has(r.chatId)||deletedByCollection.chats.has(r.chatId)))return null;
    const channel=string(r.channel); const world=channel==="speak"?"voice":channel==="build"?"build":channel==="orchestrator"?"intelligence":channel==="image"?"media":channel==="agent"?"agents":"finance";
    return {id:"usage:"+id,world,name:string(r.model)||"Usage receipt",usage:usageEvidence(r,id),parent:typeof r.chatId==="string"&&chats.has(r.chatId)?"chat:"+r.chatId:undefined,state:stateFor(r.outcome),detail:"Retained workspace receipt · "+(string(r.outcome)||"unconfirmed")+(numericCount(r.promptTokens)!==null&&numericCount(r.completionTokens)!==null&&Number.isSafeInteger((r.promptTokens as number)+(r.completionTokens as number))?" · "+((r.promptTokens as number)+(r.completionTokens as number))+" recorded tokens":""),at:date(r.at),href:"/?section=settings&pane=usage"};
  });
  collection("recovery",(r,id)=>({id:"recovery:"+id,world:"controls",name:"Recovery · "+(string(r.action)||"Saved record"),state:r.state==="open"?"attention":r.state==="resolved"?"observed":"saved",detail:"Recovery record · "+(string(r.state)||"Unknown")+". Sensitive details stay in the native recovery surface.",at:date(r.at),href:"/?section=settings&pane=recovery"}));
  collection("syncConflicts",(r,id)=>({id:"conflict:"+id,world:"controls",name:"Workspace conflict",state:"attention",detail:"Saved "+(string(r.collection)||"workspace")+" conflict. Review both variants in native settings.",at:null,href:"/?section=settings&pane=data"}));
  collection("audit",(r,id)=>({id:"audit:"+id,world:"activity",name:string(r.action)||"Audit event",state:"saved",detail:"Retained audit metadata; open activity to inspect.",at:date(r.at),href:"/?section=activity"}));
  collection("runEvents",(r,id)=>({id:"run-event:"+id,world:"activity",name:string(r.kind)||"Run event",state:"saved",detail:"Recorded run event",at:date(r.at),href:"/?section=runs"}));
  const compare=(a:NexusRecord,b:NexusRecord)=>priority[b.state]-priority[a.state]||(b.at??"").localeCompare(a.at??"")||a.id.localeCompare(b.id);
  if(search){const q=search.query.trim().toLowerCase();const all=[...byWorld.values()].flat().filter(row=>search.exactId?row.id===search.exactId:q.length>=2&&(row.name+" "+row.detail+" "+row.id).toLowerCase().includes(q)).sort(compare);const offset=Math.max(0,Math.min(10000,Math.floor(search.offset??0)));inventory.matches=all.length;inventory.records=all.slice(offset,offset+50);inventory.nextOffset=offset+50<all.length?offset+50:null;return inventory;}
  for (const rows of byWorld.values()) inventory.records.push(...rows.sort(compare).slice(0,NEXUS_LIMIT));
  return inventory;
}

/** Apply the same privacy exclusions to aggregate health as to the retained graph. */
export function nexusHealthRuns<T extends {id:string;chatId?:string}>(payload:unknown,runs:readonly T[]):T[]{
 const ws=object(payload),excluded=new Set(Array.isArray(ws?.deletedChatIds)?ws.deletedChatIds.filter((v):v is string=>typeof v==="string"):[]);
 if(Array.isArray(ws?.chats))for(const item of ws.chats){const r=object(item);if(r?.temporary===true&&typeof r.id==="string")excluded.add(r.id);}
 const privateRuns=new Set<string>();
 if(Array.isArray(ws?.runs))for(const item of ws.runs){const r=object(item);if(r&&typeof r.id==="string"&&(r.temporary===true||typeof r.chatId==="string"&&excluded.has(r.chatId)))privateRuns.add(r.id);}
 return runs.filter(r=>!privateRuns.has(r.id)&&!(r.chatId&&excluded.has(r.chatId)));
}

export type NexusNode = NexusRecord & { kind: "core" | "world" | "record"; color: string; count?: number; preview?: boolean };
export type NexusRelationship = { source:string; target:string };
export type NexusScene = { nodes: NexusNode[]; links: { source: string; target: string; kind: "contains" | "relationship" }[] };
const colors: Record<NexusState,string> = { observed:"#22D3EE",active:"#10B981",attention:"#F59E0B",unavailable:"#F43F5E",unknown:"#94A3B8",saved:"#22D3EE" };
const priority: Record<NexusState,number> = { unavailable:5,attention:4,active:3,observed:2,saved:1,unknown:0 };
export function nexusWorldState(rows: readonly NexusRecord[]): NexusState {
  return rows.reduce<NexusState>((best,r)=>priority[r.state]>priority[best]?r.state:best,"unknown");
}
export function makeNexusScene(records: readonly NexusRecord[], destination: string, totals: Record<string,number> = {}, relationships:readonly NexusRelationship[] = []): NexusScene {
  const world = NEXUS_WORLDS.find(w=>w.id===destination);
  const chosen = records.find(r=>r.id===destination);
  const makeRecord=(r:NexusRecord):NexusNode=>({...r,kind:"record",color:colors[r.state]});
  if (!world && !chosen) {
    const core:NexusNode={id:"nexus",world:"nexus",name:"Adrian's Mind OS",state:"unknown",detail:"Select a world to explore real records.",at:null,kind:"core",color:"#a78bfa"};
    const nodes:NexusNode[]=[core,...NEXUS_WORLDS.map(w=>{
      const rows=records.filter(r=>r.world===w.id);
      return {id:w.id,world:w.id,name:w.name,state:nexusWorldState(rows),detail:w.description,at:null,kind:"world" as const,color:w.color,count:totals[w.id]??(rows.length||undefined),href:w.href};
    })];
    const links:NexusScene["links"]=nodes.slice(1).map(n=>({source:"nexus",target:n.id,kind:"contains"}));
    const domains=new Map(records.map(r=>[r.id,r.world]));const seen=new Set<string>();
    for(const edge of relationships){const a=domains.get(edge.source),b=domains.get(edge.target);if(!a||!b||a===b||!NEXUS_WORLDS.some(w=>w.id===a)||!NEXUS_WORLDS.some(w=>w.id===b))continue;const key=[a,b].sort().join("|");if(!seen.has(key)){seen.add(key);links.push({source:a,target:b,kind:"relationship"});}}
    return {nodes,links};
  }
  const root:NexusNode=world?{id:world.id,world:world.id,name:world.name,state:nexusWorldState(records.filter(r=>r.world===world.id)),detail:world.description,at:null,href:world.href,kind:"core",color:world.color}: {...makeRecord(chosen!),kind:"core"};
  const neighbors=new Set(relationships.flatMap(e=>e.source===chosen?.id?[e.target]:e.target===chosen?.id?[e.source]:[]));
  const rows=world?records.filter(r=>r.world===world.id):records.filter(r=>r.id!==chosen!.id&&(r.parent===chosen!.id||r.id===chosen!.parent||neighbors.has(r.id)));
  // Prefer active/warning records on the visible scene, then most recent metadata.
  const children=[...rows].sort((a,b)=>priority[b.state]-priority[a.state]||(b.at??"").localeCompare(a.at??"")||a.id.localeCompare(b.id)).slice(0,48);
  const nodes=[root,...children.map(makeRecord)];
  const ids=new Set(nodes.map(n=>n.id));
  const links:NexusScene["links"]=children.map(r=>({source:r.parent&&ids.has(r.parent)&&r.parent!==r.id?r.parent:root.id,target:r.id,kind:r.parent&&ids.has(r.parent)&&r.parent!==r.id?"relationship":"contains"}));
  const edgeKeys=new Set(links.map(e=>[e.source,e.target].sort().join("|")));
  for(const edge of relationships){const key=[edge.source,edge.target].sort().join("|");if(edge.source===edge.target||!ids.has(edge.source)||!ids.has(edge.target)||edgeKeys.has(key))continue;edgeKeys.add(key);links.push({...edge,kind:"relationship"});}
  return {nodes,links};
}
export function nexusPath(records: readonly NexusRecord[], destination: string): string[] {
  if(destination==="nexus")return ["nexus"];
  const world=NEXUS_WORLDS.find(w=>w.id===destination);if(world)return ["nexus",world.id];
  const record=records.find(r=>r.id===destination);if(!record)return ["nexus"];
  const parents:string[]=[];const seen=new Set([record.id]);let id=record.parent;
  while(id&&parents.length<12&&!seen.has(id)){const parent=records.find(r=>r.id===id&&r.world===record.world);if(!parent)break;parents.unshift(parent.id);seen.add(parent.id);id=parent.parent;}
  return ["nexus",record.world,...parents,record.id];
}

export function publicDevelopmentRecords(input: {
  commits: readonly { sha: string; subject: string; branch: string; date: string }[];
}): NexusRecord[] {
  return input.commits.slice(0, 25).map((commit) => ({
    id: "commit:" + commit.sha,
    world: "infrastructure",
    name: commit.subject,
    state: "saved",
    detail: "Recorded development commit · " + commit.branch,
    at: commit.date,
  }));
}
