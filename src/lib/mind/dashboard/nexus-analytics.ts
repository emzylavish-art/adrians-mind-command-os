import {NEXUS_WORLDS,type NexusRecord,type NexusRelationship,type NexusState,type NexusUsageEvidence,type NexusOperationEvidence} from "./nexus-data.ts";

export const NEXUS_DIMENSIONS=[
 ["D1","Intelligence","Provider identity & orchestration"],["D2","Performance","Measured operation timing"],["D3","Reliability","Acknowledgments, failures & uncertainty"],["D4","Time","Recorded chronology & freshness"],["D5","Execution","Runs, queues, steps & schedules"],["D6","Knowledge","Retained knowledge & memory metadata"],["D7","Connectivity","Configured integrations & explicit relationships"],["D8","Security","Review, permissions & emergency protection"],["D9","Economics","Reported usage & accounted costs"],["D10","Resources","Device and infrastructure evidence"]
] as const;
export type DimensionId=typeof NEXUS_DIMENSIONS[number][0];
export const NEXUS_WORLD_DIMENSIONS:Readonly<Record<string,readonly DimensionId[]>>={
 nexus:["D1","D2","D3","D4","D5","D6","D7","D8","D9","D10"],
 agents:["D5","D1","D2","D3","D7","D8","D9","D4"],
 models:["D1","D2","D9","D3","D7","D8","D4"],
 connections:["D7","D3","D8","D2","D4"],
 knowledge:["D6","D7","D5","D4","D8"],chat:["D6","D1","D9","D4","D8"],memory:["D6","D8","D4","D7"],
 automations:["D5","D3","D2","D8","D10","D4"],
 build:["D5","D2","D3","D1","D7","D10","D9","D8","D4"],
 voice:["D1","D2","D3","D9","D10","D4","D8"],
 browser:["D7","D10","D3","D5","D8","D4"],
 intelligence:["D1","D6","D2","D3","D7","D9","D4","D8"],
 trading:["D5","D3","D8","D9","D4"],media:["D1","D5","D3","D9","D2","D4"],
 social:["D5","D3","D7","D8","D4"],finance:["D9","D1","D8","D4"],
 infrastructure:["D10","D7","D3","D2","D4","D8"],activity:["D4","D3","D5","D8"],controls:["D8","D3","D7","D4"]
};
export function recommendedNexusDimensions(selection:string,records:readonly NexusRecord[]){const world=NEXUS_WORLD_DIMENSIONS[selection]?selection:records.find(r=>r.id===selection)?.world??"nexus";return NEXUS_WORLD_DIMENSIONS[world]??NEXUS_WORLD_DIMENSIONS.nexus;}

export type MetricStatus="observed"|"partial"|"unmeasured"|"unsupported"|"unavailable"|"not_applicable"|"stale";
export type MetricUnit="count"|"ms"|"percent"|"tokens"|"USD"|"state"|"timestamp";
export type NexusAnalyticsFilter={hours:1|6|24|"retained";provider:string;project:string;agent:string;state:"all"|"attention"|NexusState};
export const DEFAULT_ANALYSIS_FILTER:NexusAnalyticsFilter={hours:24,provider:"",project:"",agent:"",state:"all"};
export type AnalyticalEdge={source:string;target:string;relation:"owns_run"|"project_member"|"schedule_run"|"task_dependency"|"delegated_run"|"parent"|"recorded_link";evidence:string;provenance:string};
export type NexusAnalyticsInput={records:readonly NexusRecord[];relationships:readonly NexusRelationship[];selection:string;filter:NexusAnalyticsFilter;now:number;checkedAt:string|null;readable:boolean;unavailable:readonly string[];partial:readonly string[];halt:"on"|"off"|"unknown";totals:Readonly<Record<string,number>>};
export type MetricObservation={id:string;version:1;value:number|string|null;status:MetricStatus;samples:number;eligible:number|null;reason:string;evidence:string[];observedAt:string|null};
export type MetricDefinition={id:string;version:1;dimension:DimensionId;applicableWorlds:readonly string[];scope:"owner";freshness:"recorded"|"read_age"|"60_second_heartbeat";label:string;unit:MetricUnit;source:string;definition:string;aggregation:"count"|"sum"|"percentile"|"ratio"|"latest"|"status";window:"snapshot"|"events";read:(ctx:AnalyticsContext)=>Omit<MetricObservation,"id"|"version">};
type OperationRow={record:NexusRecord;operation:NexusOperationEvidence;at:number;latency:number|null};
type UsageRow={record:NexusRecord;usage:NexusUsageEvidence};
export type AnalyticsContext={input:NexusAnalyticsInput;rows:NexusRecord[];edges:AnalyticalEdge[];operations:OperationRow[];usage:UsageRow[];costs:NexusRecord[];windowStart:number;coveragePartial:boolean;selectionAvailable:boolean};
const worldIds=new Set(NEXUS_WORLDS.map(w=>w.id));
const time=(v:string|null|undefined)=>{const t=v?Date.parse(v):NaN;return Number.isFinite(t)?t:null;};
const number=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const known=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>=0;
const validRecord=(r:NexusRecord)=>!r.id.startsWith("feature:")&&!r.id.startsWith("lane:")&&!r.id.startsWith("commit:")&&!r.id.startsWith("unavailable:");
const evidence=(rows:readonly NexusRecord[])=>[...new Set(rows.map(r=>r.id))].slice(0,12);
const latest=(rows:readonly NexusRecord[],now:number)=>rows.map(r=>time(r.at)).filter((t):t is number=>t!==null&&t<=now).sort((a,b)=>b-a)[0];
export function analyticsEdges(records:readonly NexusRecord[],relations:readonly NexusRelationship[]):AnalyticalEdge[]{
 const ids=new Set(records.map(r=>r.id)),out:AnalyticalEdge[]=[],seen=new Set<string>(),pairs=new Set<string>();
 const add=(source:string,target:string,relation:AnalyticalEdge["relation"],ref:string,provenance:string)=>{
  if(source===target||!ids.has(source)||!ids.has(target))return;
  const key=JSON.stringify([source,target,relation]);if(seen.has(key))return;seen.add(key);pairs.add(JSON.stringify([source,target]));out.push({source,target,relation,evidence:ref,provenance});
 };
 for(const row of records){
  if(row.parent){const relation=row.id.startsWith("run:")&&row.parent.startsWith("agent:")?"owns_run":row.parent.startsWith("project:")?"project_member":"parent";add(row.parent,row.id,relation,row.id,row.source??"Recorded parent");}
  if(row.projectId)add("project:"+row.projectId,row.id,"project_member",row.id,row.source??"Recorded project association");
  for(const ref of row.relatedIds??[]){const relation=row.id.startsWith("task:")&&ref.startsWith("task:")?"task_dependency":row.id.startsWith("run:")&&ref.startsWith("schedule:")?"schedule_run":row.id.startsWith("run:")&&ref.startsWith("run:")?"delegated_run":"recorded_link";add(ref,row.id,relation,row.id,row.source??"Recorded related ID");}
 }
 for(const e of relations)if(!pairs.has(JSON.stringify([e.source,e.target])))add(e.source,e.target,"recorded_link",e.target,"Existing Nexus relation; association only");
 return out.sort((a,b)=>a.source.localeCompare(b.source)||a.target.localeCompare(b.target)||a.relation.localeCompare(b.relation));
}
export function traceNexusDependencies(records:readonly NexusRecord[],edges:readonly AnalyticalEdge[],root:string,direction:"both"|"upstream"|"downstream"="both",maxDepth=3,maxNodes=30){
 const limit=Math.max(1,Math.min(100,maxNodes)),depthLimit=Math.max(1,Math.min(5,maxDepth)),map=new Map(records.map(r=>[r.id,r]));
 const visited=new Set<string>(),queue:{id:string;depth:number}[]=map.has(root)?[{id:root,depth:0}]:[],links:AnalyticalEdge[]=[],seenEdges=new Set<string>();let truncated=false;
 if(queue.length)visited.add(root);
 const adjacent=new Map<string,AnalyticalEdge[]>();for(const e of edges){if(!map.has(e.source)||!map.has(e.target))continue;for(const id of direction==="upstream"?[e.target]:direction==="downstream"?[e.source]:[e.source,e.target]){const a=adjacent.get(id)??[];a.push(e);adjacent.set(id,a);}}
 for(let i=0;i<queue.length;i++){const item=queue[i];for(const e of adjacent.get(item.id)??[]){const next=e.source===item.id?e.target:e.source;const key=JSON.stringify([e.source,e.target,e.relation]);if(seenEdges.has(key))continue;
  if(!visited.has(next)){if(item.depth>=depthLimit||visited.size>=limit){truncated=true;continue;}visited.add(next);queue.push({id:next,depth:item.depth+1});}
  seenEdges.add(key);if(links.length<200)links.push(e);else truncated=true;
 }}
 return {nodes:queue.map(q=>({record:map.get(q.id)!,depth:q.depth})),links,truncated};
}
function scopeRows(records:readonly NexusRecord[],selection:string){
 if(selection==="nexus")return records.filter(validRecord);
 if(worldIds.has(selection))return records.filter(r=>validRecord(r)&&(r.world===selection||(selection==="models"&&!!r.usage)||(selection==="finance"&&!!r.usage)||(selection==="chat"&&r.usage?.channel==="chat")));
 const selected=records.find(r=>r.id===selection);if(!selected)return [];
 // Descendants only: other connected objects are shown by the explicit dependency tracer, not counted as descendants.
 const ids=new Set([selection]);if(selection.startsWith("agent:"))for(const r of records)if(r.agentId===selection.slice(6))ids.add(r.id);if(selection.startsWith("project:"))for(const r of records)if(r.projectId===selection.slice(8))ids.add(r.id);for(let i=0;i<5;i++){const before=ids.size;for(const r of records)if(r.parent&&ids.has(r.parent))ids.add(r.id);if(ids.size===before)break;}
 return records.filter(r=>validRecord(r)&&ids.has(r.id));
}
export function matchNexusAnalytics(r:NexusRecord,f:NexusAnalyticsFilter){
 // Configured identity is not used as an actual provider on a receipt.
 const provider=r.usage?.provider??r.operation?.provider??r.recordedProvider??(!r.usage&&!r.operation?r.configuredProvider:null);
 return (!f.provider||provider===f.provider)&&(!f.project||r.projectId===f.project||r.id==="project:"+f.project)&&(!f.agent||r.agentId===f.agent||r.id==="agent:"+f.agent||r.parent==="agent:"+f.agent)&&(f.state==="all"||(f.state==="attention"?(r.state==="attention"||r.state==="unavailable"):r.state===f.state));
}
const inWindow=(at:number|null,ctx:Pick<AnalyticsContext,"input"|"windowStart">)=>at!==null&&at>=ctx.windowStart&&at<=ctx.input.now;
function usageQuality(r:NexusRecord){const u=r.usage!;return (u.outcome==="completed"?8:0)+(number(u.inputTokens)?2:0)+(number(u.outputTokens)?2:0)+(r.source==="durable:usage"?1:0);}
export function createAnalyticsContext(input:NexusAnalyticsInput):AnalyticsContext{
 const normalized={...input,filter:{...input.filter,hours:[1,6,24,"retained"].includes(input.filter.hours)?input.filter.hours:24} as NexusAnalyticsFilter};
 const all=[...new Map(normalized.records.slice(0,5000).map(r=>[r.id,r])).values()];
 const edges=analyticsEdges(all,normalized.relationships.slice(0,10000));
 const rows=scopeRows(all,input.selection).filter(r=>matchNexusAnalytics(r,normalized.filter));
 const windowStart=normalized.filter.hours==="retained"?0:normalized.now-normalized.filter.hours*3600000;
 const ctx={input:normalized,rows,edges,windowStart};
 const uses=new Map<string,UsageRow>(),ops=new Map<string,OperationRow>(),conflicts=new Set<string>();let usageConflict=false;
 for(const r of rows){
  const u=r.usage;
  if(u&&inWindow(time(r.at),ctx)){
   const previous=uses.get(u.key);
   if(previous&&usageQuality(r)===usageQuality(previous.record)&&JSON.stringify(previous.usage)!==JSON.stringify(u))usageConflict=true;
   if(!previous||usageQuality(r)>usageQuality(previous.record)||usageQuality(r)===usageQuality(previous.record)&&(r.at??"")>(previous.record.at??""))uses.set(u.key,{record:r,usage:u});
  }
  const op=r.operation;if(!op)continue;
  const start=time(op.startedAt),end=time(op.finishedAt);
  if(start===null||start>input.now||end!==null&&(end<start||end>input.now))continue;
  if(["succeeded","failed","not_sent"].includes(op.state)&&end===null)continue;
  const at=end??start;if(!inWindow(at,ctx))continue;
  const old=ops.get(op.id);
  if(old){if(JSON.stringify(old.operation)!==JSON.stringify(op))conflicts.add(op.id);continue;}
  ops.set(op.id,{record:r,operation:op,at,latency:end!==null&&["succeeded","failed"].includes(op.state)?end-start:null});
 }
 for(const id of conflicts)ops.delete(id);
 const coveragePartial=!input.readable||input.partial.length>0||input.unavailable.length>0||all.length!==input.records.length||conflicts.size>0||usageConflict||Object.entries(input.totals).some(([w,n])=>n>all.filter(r=>r.world===w).length);
 return {...ctx,operations:[...ops.values()].sort((a,b)=>b.at-a.at),usage:[...uses.values()],costs:rows.filter(r=>r.cost&&inWindow(time(r.at),ctx)),coveragePartial,selectionAvailable:input.selection==="nexus"||worldIds.has(input.selection)||all.some(r=>r.id===input.selection)};
}
function result(ctx:AnalyticsContext,value:number|string|null,rows:readonly NexusRecord[],reason:string,eligible:number|null=rows.length,status?:MetricStatus,samples=rows.length):Omit<MetricObservation,"id"|"version">{
 const at=latest(rows,ctx.input.now);
 return {value,status:status??(value===null?"unmeasured":ctx.coveragePartial?"partial":"observed"),samples,eligible,reason,evidence:evidence(rows),observedAt:at===undefined?null:new Date(at).toISOString()};
}
function missing(ctx:AnalyticsContext,reason:string,status:MetricStatus="unmeasured"){return result(ctx,null,[],reason,null,status,0);}
function countRows(ctx:AnalyticsContext,rows:readonly NexusRecord[],predicate:(r:NexusRecord)=>boolean,reason:string){
 if(!ctx.selectionAvailable)return missing(ctx,"Selected record is unavailable.","unavailable");
 if(!rows.length)return missing(ctx,"No applicable records are loaded for this selection. "+reason,ctx.input.unavailable.length?"unavailable":"unmeasured");
 const matched=rows.filter(predicate);return result(ctx,matched.length,matched.length?matched:rows,reason+" Eligible loaded records: "+rows.length+".",rows.length,undefined,rows.length);
}
function opCount(ctx:AnalyticsContext,p:(op:OperationRow)=>boolean,reason:string){
 if(!ctx.operations.length)return missing(ctx,"No valid retained connected-operation timing evidence in this window.");
 const matched=ctx.operations.filter(p);return result(ctx,matched.length,(matched.length?matched:ctx.operations).map(x=>x.record),reason+" Eligible retained operations: "+ctx.operations.length+".",ctx.operations.length,undefined,ctx.operations.length);
}
const runRows=(c:AnalyticsContext)=>c.rows.filter(r=>r.runState);
const scheduleRows=(c:AnalyticsContext)=>c.rows.filter(r=>r.schedule);
const measuredLatency=(c:AnalyticsContext)=>c.operations.filter(o=>o.latency!==null);
function latency(c:AnalyticsContext,p:number,min:number){const values=measuredLatency(c);if(values.length<min)return missing(c,"Requires at least "+min+" valid terminal operation duration sample(s); "+values.length+" available.");const sorted=values.map(o=>o.latency!).sort((a,b)=>a-b);return result(c,sorted[Math.ceil(p*sorted.length)-1],values.map(o=>o.record),"Nearest-rank percentile of retained succeeded/failed external operation durations; not model TTFT.",c.operations.length,values.length<c.operations.length?"partial":undefined);}
function tokens(c:AnalyticsContext,key:"inputTokens"|"outputTokens"){const measured=c.usage.filter(u=>number(u.usage[key]));if(!measured.length)return missing(c,"No numeric provider-reported "+(key==="inputTokens"?"input":"output")+" counts in the selected receipts. Unknown is not zero.");const total=measured.reduce((n,u)=>n+u.usage[key]!,0);return Number.isSafeInteger(total)?result(c,total,measured.map(u=>u.record),"Deduplicated retained receipt stages; not all requests.",c.usage.length,measured.length<c.usage.length?"partial":undefined):missing(c,"Aggregate exceeds the safe numeric range.");}
const def=(id:string,dimension:DimensionId,label:string,unit:MetricUnit,source:string,definition:string,aggregation:MetricDefinition["aggregation"],window:MetricDefinition["window"],read:MetricDefinition["read"]):MetricDefinition=>({id,version:1,dimension,label,unit,source,definition,aggregation,window,scope:"owner",freshness:id==="time.read"?"read_age":id.startsWith("resources.")?"60_second_heartbeat":"recorded",applicableWorlds:Object.keys(NEXUS_WORLD_DIMENSIONS).filter(w=>NEXUS_WORLD_DIMENSIONS[w].includes(dimension)),read});
export const NEXUS_METRICS:readonly MetricDefinition[]=[
 def("model.receipts","D1","Recorded model receipts","count","usage","Unique retained operation/stage receipts in window","count","events",c=>c.usage.length?result(c,c.usage.length,c.usage.map(u=>u.record),"Reported model metadata, not answer quality."):missing(c,"No retained model receipts in this window.")),
 def("model.helpers","D1","Helper receipts","count","usage","Receipts explicitly attributed to helpers","count","events",c=>c.usage.some(u=>u.usage.role!==null)?result(c,c.usage.filter(u=>u.usage.role==="helper").length,c.usage.filter(u=>u.usage.role==="helper").map(u=>u.record),"Only explicit helper attribution.",c.usage.length,c.usage.some(u=>u.usage.role===null)?"partial":undefined,c.usage.filter(u=>u.usage.role!==null).length):missing(c,"Helper attribution was not recorded.")),
 def("model.changed","D1","Requested / reported differ","count","usage","Completed receipts with both model labels and different values","count","events",c=>{const rows=c.usage.filter(u=>u.usage.outcome==="completed"&&u.usage.dispatch==="sent"&&u.usage.requestedModel&&u.usage.reportedModel);return rows.length?result(c,rows.filter(u=>u.usage.requestedModel!==u.usage.reportedModel).length,rows.map(u=>u.record),"Difference is not proof of a fallback reason.",rows.length,c.usage.length!==rows.length?"partial":undefined):missing(c,"No completed sent receipt has both identities.");}),
 def("performance.p50","D2","Median operation duration","ms","run.externalOperation","Nearest rank median; minimum 1 valid duration","percentile","events",c=>latency(c,.5,1)),
 def("performance.p95","D2","95th percentile duration","ms","run.externalOperation","Nearest rank p95; minimum 20 valid durations","percentile","events",c=>latency(c,.95,20)),
 def("performance.ttft","D2","Time to first token","ms","provider instrumentation","Requires a measured first-token timestamp","latest","events",c=>missing(c,"No first-token instrumentation is exposed by the current dashboard sources.","unsupported")),
 def("performance.queue","D2","Oldest loaded queued run","ms","workspace:runs","Elapsed time since earliest valid queued creation timestamp","latest","snapshot",c=>{const rows=runRows(c).filter(r=>r.runState==="queued"&&time(r.createdAt)!==null&&time(r.createdAt)!<=c.input.now);return rows.length?result(c,c.input.now-Math.min(...rows.map(r=>time(r.createdAt)!)),rows,"Current loaded queued runs; not worker capacity."):missing(c,"No loaded queued run with valid creation time.");}),
 def("reliability.ack","D3","Acknowledged operations","count","run.externalOperation","Latest retained operation per run, deduplicated","count","events",c=>opCount(c,o=>o.operation.state==="succeeded","Acknowledgment is not objective verification.")),
 def("reliability.failed","D3","Failed operations","count","run.externalOperation","Known failed terminal operations","count","events",c=>opCount(c,o=>o.operation.state==="failed","Policy refusals are counted separately.")),
 def("reliability.unknown","D3","Unknown outcomes","count","run.externalOperation","Operations with unresolved outcome","count","events",c=>opCount(c,o=>o.operation.state==="unknown","Do not retry before reconciliation.")),
 def("reliability.rate","D3","Acknowledgment rate","percent","run.externalOperation","Succeeded / (succeeded + failed); excludes unknown, pending and not sent","ratio","events",c=>{const terminal=c.operations.filter(o=>["succeeded","failed"].includes(o.operation.state));const ok=terminal.filter(o=>o.operation.state==="succeeded").length;return terminal.length?result(c,100*ok/terminal.length,terminal.map(o=>o.record),ok+"/"+terminal.length+" known terminal operations; not uptime.",terminal.length,c.operations.length!==terminal.length?"partial":undefined):missing(c,"No known terminal denominator.");}),
 def("reliability.uptime","D3","Service uptime","percent","continuous independent probes","Requires sampled availability across a defined period","ratio","events",c=>missing(c,"Current saved configuration and passive receipts do not establish uptime.","unsupported")),
 def("time.events","D4","Timestamped retained records","count","owner metadata","Loaded records with valid timestamps in selected window","count","events",c=>countRows(c,c.rows,r=>inWindow(time(r.at),c),"Record timestamps, not a complete event log.")),
 def("time.last","D4","Latest record timestamp","timestamp","owner metadata","Latest valid loaded record timestamp","latest","snapshot",c=>{const at=latest(c.rows,c.input.now);return at===undefined?missing(c,"No timestamped loaded record."):result(c,new Date(at).toISOString(),c.rows.filter(r=>time(r.at)===at),"Record time is distinct from source read time.");}),
 def("time.read","D4","Dashboard read age","ms","dashboard snapshot","Elapsed since latest verified account-source read attempt","latest","snapshot",c=>{const at=time(c.input.checkedAt);return at===null||at>c.input.now?missing(c,"No valid account read time."):result(c,c.input.now-at,[],"Read attempt age; not the age or success of every source.",null,c.input.now-at>120000?"stale":c.input.unavailable.length?"partial":"observed",1);}),
 def("execution.queued","D5","Queued runs","count","workspace:runs","Loaded runs with saved queued state","count","snapshot",c=>countRows(c,runRows(c),r=>r.runState==="queued","Snapshot count, not execution confirmation.")),
 def("execution.running","D5","Recorded running runs","count","workspace:runs","Loaded runs marked running","count","snapshot",c=>countRows(c,runRows(c),r=>r.runState==="running","Recorded state, not a live worker probe.")),
 def("execution.paused","D5","Paused runs","count","workspace:runs","Loaded runs marked paused","count","snapshot",c=>countRows(c,runRows(c),r=>r.runState==="paused","Paused metadata.")),
 def("execution.steps","D5","Recorded step receipts","count","workspace:runs","Sum of explicitly recorded step receipts from loaded run plans","sum","snapshot",c=>{const rows=runRows(c).filter(r=>r.progress);return rows.length?result(c,rows.reduce((n,r)=>n+r.progress!.recorded,0),rows,"Recorded receipts, not verified objectives.",rows.length):missing(c,"No loaded run plan progress.");}),
 def("execution.verified","D5","Explicitly verified objectives","count","workspace:runs","Loaded runs with explicit verification state","count","snapshot",c=>{const rows=runRows(c).filter(r=>r.verificationState);return countRows(c,rows,r=>r.verificationState==="verified","Verification state is separate from completion or provider acknowledgment.");}),
 def("execution.schedules","D5","Enabled schedules","count","workspace:schedules","Loaded enabled schedules","count","snapshot",c=>countRows(c,scheduleRows(c),r=>r.schedule!.enabled,"Due time is not proof of worker dispatch.")),
 def("execution.review","D5","Missed schedules for review","count","workspace:schedules","Loaded schedules with recovery pending","count","snapshot",c=>countRows(c,scheduleRows(c),r=>r.schedule!.review,"Explicitly recorded review requirement.")),
 def("knowledge.records","D6","Knowledge metadata","count","workspace / granted Notion","Loaded project, file, chat and memory metadata","count","snapshot",c=>{const rows=c.rows.filter(r=>["knowledge","memory","chat"].includes(r.world));return countRows(c,rows,()=>true,"No private message or memory body is included.");}),
 def("knowledge.notion","D6","Granted Notion pages loaded","count","owner Notion graph","Loaded Notion page records only","count","snapshot",c=>{const rows=c.rows.filter(r=>r.id.startsWith("notion:"));return rows.length?result(c,rows.length,rows,"Metadata from granted pages, not complete workspace synchronization."):missing(c,"No granted Notion page records loaded.");}),
 def("knowledge.sync","D6","Index synchronization lag","ms","index telemetry","Requires source and index revision timestamps","latest","events",c=>missing(c,"Index synchronization timing is not instrumented in this dashboard.","unsupported")),
 def("connectivity.saved","D7","Saved connection records","count","owner connection registry","Configured records, not proven connectivity","count","snapshot",c=>{const rows=c.rows.filter(r=>r.id.startsWith("connection:")||r.id.startsWith("saved-model:"));return rows.length?result(c,rows.length,rows,"Saved configurations may include overlapping records; not a count of unique live services."):missing(c,"No connection registry records loaded.");}),
 def("connectivity.edges","D7","Recorded relationships","count","explicit owner record IDs","Edges with both endpoints in the selected loaded population","count","snapshot",c=>{if(!c.rows.length)return missing(c,"No loaded entities to relate.");const ids=new Set(c.rows.map(r=>r.id));const edges=c.edges.filter(e=>ids.has(e.source)&&ids.has(e.target));const endpoints=new Set(edges.flatMap(e=>[e.source,e.target]));return result(c,edges.length,c.rows.filter(r=>endpoints.has(r.id)),"Explicit record associations; not proof of causal dependency.",c.rows.length);}),
 def("security.halt","D8","Emergency protection","state","owner durable halt","Current acknowledged account halt state","status","snapshot",c=>c.input.halt==="unknown"?missing(c,"Server halt state is unavailable or unverified.","unavailable"):result(c,c.input.halt==="on"?"Engaged":"Not engaged",[],"Account-wide state, independent of analytical filters.",null,"observed",1)),
 def("security.policy","D8","Provider dispatch policy","state","durable dispatch policy","Saved pause control; separate from financial approvals","status","snapshot",c=>{const rows=c.rows.filter(r=>r.dispatchPolicy);return rows.length?result(c,rows[0].dispatchPolicy!.paused?"Paused":"Eligible requests permitted",rows,"Does not grant any provider or spending approval."):missing(c,"No dispatch policy in this selection.");}),
 def("security.pending","D8","Requested run approvals","count","workspace:runs","Loaded runs with explicit requested approval","count","snapshot",c=>countRows(c,runRows(c),r=>r.approvalState==="requested","Review the exact operation in native controls; analytics does not grant approval.")),
 def("security.refused","D8","Refused before dispatch","count","run.externalOperation","Explicit not-sent operation state","count","events",c=>opCount(c,o=>o.operation.state==="not_sent","Not a provider failure.")),
 def("economics.input","D9","Reported input tokens","tokens","usage","Sum known input token values after receipt-stage deduplication","sum","events",c=>tokens(c,"inputTokens")),
 def("economics.output","D9","Reported output tokens","tokens","usage","Sum known output token values after receipt-stage deduplication","sum","events",c=>tokens(c,"outputTokens")),
 def("economics.actual","D9","Accounted actual cost","USD","durable financial ledger","Sum valid actual amounts with provider/invoice/free basis; by record update time","sum","events",c=>{const rows=c.costs.filter(r=>number(r.cost!.actualMicros)&&["provider_reported","owner_invoice","verified_free"].includes(r.cost!.basis));if(!rows.length)return missing(c,"No reported actual cost in this selection; unknown is not free.");const total=rows.reduce((n,r)=>n+r.cost!.actualMicros!,0);return Number.isSafeInteger(total)?result(c,total/1000000,rows,"USD, retained financial records by update time; not a complete bill.",c.costs.length,rows.length<c.costs.length?"partial":undefined):missing(c,"Aggregate exceeds safe precision.");}),
 def("economics.unknown","D9","Unmeasured cost records","count","durable financial ledger","Loaded financial records without an eligible actual amount","count","events",c=>countRows(c,c.costs,r=>!number(r.cost!.actualMicros)||!["provider_reported","owner_invoice","verified_free"].includes(r.cost!.basis),"Unknown amount is not zero.")),
 def("resources.heartbeat","D10","Recent device heartbeats","count","durable device records","Loaded paired devices observed within 60 seconds","count","snapshot",c=>countRows(c,c.rows.filter(r=>r.heartbeat),r=>{const at=time(r.at);return at!==null&&at<=c.input.now&&c.input.now-at<=60000;},"A heartbeat is not proof of available capacity.")),
 def("resources.stale","D10","Stale device heartbeats","count","durable device records","Loaded paired devices with valid heartbeat older than 60 seconds","count","snapshot",c=>{const rows=c.rows.filter(r=>r.heartbeat&&time(r.at)!==null&&time(r.at)!<=c.input.now);return countRows(c,rows,r=>c.input.now-time(r.at)!>60000,"Inspect the device; no availability conclusion is inferred.");}),
 def("resources.jobs","D10","Loaded device jobs","count","durable device jobs","Retained device and Build job metadata","count","snapshot",c=>{const rows=c.rows.filter(r=>r.id.startsWith("pc-job:"));return countRows(c,rows,()=>true,"Job records do not prove free worker capacity.");}),
 def("resources.capacity","D10","Worker capacity","count","worker capacity instrumentation","Requires authoritative capacity and utilization counters","latest","snapshot",c=>missing(c,"No worker capacity counter is exposed by current dashboard sources.","unsupported"))
];
export function evaluateNexusMetrics(ctx:AnalyticsContext,registry:readonly MetricDefinition[]=NEXUS_METRICS):MetricObservation[]{
 const ids=new Set<string>();return registry.map(d=>{if(ids.has(d.id))throw Error("Duplicate metric ID: "+d.id);ids.add(d.id);const x=d.read(ctx);const world=NEXUS_WORLD_DIMENSIONS[ctx.input.selection]?ctx.input.selection:ctx.input.records.find(r=>r.id===ctx.input.selection)?.world;if(x.value===null&&world&&!d.applicableWorlds.includes(world)&&ctx.selectionAvailable)return {id:d.id,version:1,...missing(ctx,"No applicable measurement for this world and current selection.","not_applicable")};if(typeof x.value==="number"&&!known(x.value))return {id:d.id,version:1,...missing(ctx,"Invalid numeric result.")};return {id:d.id,version:1,...x};});
}
export function analyticsTimeline(ctx:AnalyticsContext,limit=30){
 const entries=[...ctx.operations.map(o=>({id:"op:"+o.operation.id,recordId:o.record.id,at:new Date(o.at).toISOString(),name:"External operation",state:o.operation.state,source:"run.externalOperation"})),...ctx.usage.map(u=>({id:"usage:"+u.usage.key,recordId:u.record.id,at:u.record.at!,name:"Model receipt · "+(u.usage.reportedModel??"unreported model"),state:u.usage.outcome??"unknown",source:u.record.source??"Usage metadata"})),...ctx.rows.filter(r=>!r.usage&&!r.operation&&inWindow(time(r.at),ctx)).map(r=>({id:r.id,recordId:r.id,at:r.at!,name:r.name,state:r.state,source:r.source??"Recorded metadata"}))];
 return entries.sort((a,b)=>b.at.localeCompare(a.at)||a.id.localeCompare(b.id)).slice(0,Math.max(1,Math.min(100,limit)));
}
export function analyticsHistory(ctx:AnalyticsContext){
 const start=ctx.input.filter.hours==="retained"?Math.max(0,ctx.input.now-86400000):ctx.windowStart;
 const bins=Array.from({length:8},(_,i)=>({at:new Date(start+(ctx.input.now-start)*i/8).toISOString(),acknowledged:0,failed:0,other:0}));
 for(const o of ctx.operations){if(o.at<start||o.at>ctx.input.now)continue;const i=Math.min(7,Math.floor((o.at-start)/Math.max(1,ctx.input.now-start)*8));if(o.operation.state==="succeeded")bins[i].acknowledged++;else if(o.operation.state==="failed")bins[i].failed++;else bins[i].other++;}
 return {bins,from:new Date(start).toISOString(),to:new Date(ctx.input.now).toISOString(),sampleCount:bins.reduce((n,b)=>n+b.acknowledged+b.failed+b.other,0)};
}
export type NexusFinding={id:string;rule:string;title:string;reason:string;severity:"review"|"attention";evidence:string[];investigate:string};
export function nexusFindings(c:AnalyticsContext):NexusFinding[]{
 const out:NexusFinding[]=[];
 const add=(id:string,rule:string,title:string,reason:string,rows:NexusRecord[],investigate:string,severity:NexusFinding["severity"]="review")=>out.push({id,rule,title,reason,severity,evidence:evidence(rows),investigate});
 for(const r of c.rows){
  const at=time(r.at),created=time(r.createdAt);
  if(r.heartbeat&&at!==null&&at<=c.input.now&&c.input.now-at>60000)add("heartbeat:"+r.id,"heartbeat-age/v1","Stale device heartbeat","Last recorded heartbeat exceeds 60 seconds.",[r],"Inspect device connectivity and native worker evidence.");
  if(r.runState==="queued"&&created!==null&&created<=c.input.now&&c.input.now-created>900000)add("queue:"+r.id,"queue-age/v1","Long queued run","Saved queued creation time exceeds 15 minutes; it may have been requeued.",[r],"Inspect scheduling, authorization and worker readiness.");
  if(r.operation?.state==="unknown"||r.facts?.some(f=>f.label==="Dispatch outcome"&&f.value==="Unresolved"))add("unresolved:"+r.id,"unresolved-outcome/v1","Unresolved dispatch outcome","A recorded outcome requires reconciliation before retry.",[r],"Inspect the native run and its acknowledgment history.","attention");
 }
 const refused=c.operations.filter(o=>o.operation.state==="not_sent");if(refused.length)add("refused","pre-dispatch-refusal/v1","Dispatch refused before sending",refused.length+" retained not-sent operation(s), not a provider failure.",refused.map(o=>o.record),"Review authorization, policy and provider configuration.");
 const failed=new Map<string,OperationRow[]>();for(const o of c.operations)if(o.operation.state==="failed"&&o.operation.provider&&o.at>=c.input.now-86400000){const group=failed.get(o.operation.provider)??[];group.push(o);failed.set(o.operation.provider,group);}
 for(const [provider,rows] of failed)if(rows.length>=3)add("fail:"+provider,"repeated-failure/v1","Repeated recorded failures",rows.length+" failed operations attributed to "+provider+" in the selected window (at most 24 hours). Association is not causation.",rows.map(r=>r.record),"Inspect operation receipts and the provider's current authorized status.","attention");
 const latencyByProvider=new Map<string,OperationRow[]>();for(const o of c.operations){if(!o.operation.provider||o.latency===null||o.at<c.input.now-86400000)continue;const a=latencyByProvider.get(o.operation.provider)??[];a.push(o);latencyByProvider.set(o.operation.provider,a);}
 for(const [provider,rows] of latencyByProvider){if(rows.length<21)continue;const [newest,...baseline]=rows.sort((a,b)=>b.at-a.at);const samples=baseline.map(o=>o.latency!).sort((a,b)=>a-b),median=samples[Math.ceil(samples.length/2)-1];if(newest.latency!>=1000&&newest.latency!>Math.max(1000,median*2))add("latency:"+provider,"latency-candidate/v1","Unusually long recorded operation","Latest duration "+newest.latency+" ms exceeds twice the median ("+median+" ms) of "+samples.length+" earlier same-provider retained operations in the last 24 hours. Workloads may differ.",[newest.record,...baseline.slice(0,11).map(o=>o.record)],"Compare operation type, workload and timing evidence before diagnosing a cause.");}
 const byId=new Map(c.input.records.map(r=>[r.id,r]));for(const edge of c.edges){if(edge.relation!=="task_dependency")continue;const source=byId.get(edge.source),target=c.rows.find(r=>r.id===edge.target);if(source?.state==="unavailable"&&target?.state==="attention")add("prerequisite:"+edge.target,"dependency-review/v1","Recorded prerequisite unavailable","A saved prerequisite is unavailable while its linked task needs attention. This association is not a proven cause.",[source,target],"Review the prerequisite and task in the native project.");}
 return [...new Map(out.map(f=>[f.id,f])).values()].slice(0,40);
}
export function analyticsOptions(records:readonly NexusRecord[]){
 const values=(items:(string|null|undefined)[])=>[...new Set(items.filter((v):v is string=>Boolean(v)))].sort().slice(0,100);
 return {providers:values(records.map(r=>r.usage?.provider??r.operation?.provider??r.recordedProvider??(!r.usage&&!r.operation?r.configuredProvider:null))),projects:values(records.flatMap(r=>[r.projectId])),agents:values(records.flatMap(r=>[r.agentId]))};
}

/** Cross-domain matrix: the same versioned definition and filter for each authorized scope.
 * Bounded display selection is independent of registry size; never normalize missing values.
 */
export function nexusMetricMatrix(input:NexusAnalyticsInput,requestedScopes:readonly string[],metricIds:readonly string[],registry:readonly MetricDefinition[]=NEXUS_METRICS){
 const validScopes=new Set(["nexus",...NEXUS_WORLDS.map(w=>w.id),...input.records.map(r=>r.id)]);
 const scopes=[...new Set([input.selection,...requestedScopes])].filter(id=>validScopes.has(id)).slice(0,4);
 const requested=new Set(metricIds.slice(0,12)),definitions=registry.filter(d=>requested.has(d.id));
 const columns=scopes.map(selection=>({selection,values:evaluateNexusMetrics(createAnalyticsContext({...input,selection}),definitions)}));
 return {definitions,columns};
}
export function nexusProjection(matrix:ReturnType<typeof nexusMetricMatrix>,xId:string,yId:string){
 const x=matrix.definitions.find(m=>m.id===xId),y=matrix.definitions.find(m=>m.id===yId);
 const numeric=(m:MetricDefinition|undefined)=>m&&["count","ms","percent","tokens","USD"].includes(m.unit);
 if(!x||!y||xId===yId||!numeric(x)||!numeric(y))return {points:[],omitted:matrix.columns.length};
 const points=matrix.columns.flatMap(c=>{const a=c.values.find(v=>v.id===xId),b=c.values.find(v=>v.id===yId);return typeof a?.value==="number"&&typeof b?.value==="number"&&known(a.value)&&known(b.value)?[{selection:c.selection,x:a.value,y:b.value,partial:a.status==="partial"||b.status==="partial"}]:[];});
 return {points,omitted:matrix.columns.length-points.length};
}
