import { replaceControlChars } from "../control-chars.ts";
import type { Sql } from "@/lib/db";
import type { NexusRecord } from "./nexus-data.ts";
import { readUsageLedger } from "../usage-ledger.server.ts";
import { readFinancialSnapshot } from "../financial-policy.server.ts";
import { readDispatchPolicy } from "../dispatch-controls.server.ts";
import { projectNexusWorkspace } from "./nexus-data.ts";
import { listAiProviders, type PublicAiProvider } from "../ai-provider-config.server.ts";
import { listCustomConnections, type PublicConnection } from "../custom-connection.ts";
import { listEnvironmentModelCatalogs } from "../environment-model-catalog.server.ts";
import type { EnvironmentModelCatalog } from "../environment-model-catalog.ts";

const stamp=(v:unknown)=>{const d=v instanceof Date?v:typeof v==="string"?new Date(v):null;return d&&Number.isFinite(d.getTime())?d.toISOString():null;};
const txt=(v:unknown,max=120)=>typeof v==="string"?replaceControlChars(v," ").slice(0,max):"";
const state=(s:unknown):NexusRecord["state"]=>/^(running|managed|dispatching)$/.test(String(s))?"active":/^(failed|error|timeout|uncertain|cancel_requested)$/.test(String(s))?"attention":/^(completed|done|succeeded)$/.test(String(s))?"observed":"saved";
type Row={id:string;label?:string;status?:string;at?:string|Date;kind?:string;parent?:string;version?:string|number};
const rows=(data:Row[],world:string,prefix:string,name:string,href:string):NexusRecord[]=>data.map(r=>({id:prefix+r.id,world,source:"durable:"+prefix.replace(/:$/,""),name:txt(r.label)||name,state:state(r.status),detail:"Durable record · "+(txt(r.status)||"status unverified"),at:stamp(r.at),href,parent:r.parent?prefix==="pc-job:"?"device:"+r.parent:undefined:undefined}));
/** Safe owner-provider projection. A saved credential/catalogue is not an inference receipt. */
export function projectProviderHealthRecords(providers: readonly PublicAiProvider[]): NexusRecord[] {
  return providers.slice(0, 80).map(provider => {
    const model = txt(provider.defaultModel, 180);
    const profile = provider.modelProfiles?.find(item => item.id === model);
    const checkedAt = stamp(provider.catalogCheckedAt);
    const inferenceAt = stamp(provider.inferenceVerifiedAt);
    const failedAt = stamp(provider.inferenceFailedAt);
    const latestExecution = profile?.lastExecution;
    const latestExecutionAt = stamp(latestExecution?.at);
    const executionFailureIsNewer = Boolean(latestExecution && latestExecution.outcome !== "succeeded"
      && latestExecutionAt && (!inferenceAt || Date.parse(latestExecutionAt) > Date.parse(inferenceAt)));
    const failureIsNewer = Boolean(failedAt && (!inferenceAt || Date.parse(failedAt) > Date.parse(inferenceAt)))
      || executionFailureIsNewer;
    const blocked = ["credentials_rejected", "failed", "unavailable", "rate_limited", "quota_or_rate_limited", "billing_required", "permission_denied"].includes(provider.status);
    const state: NexusRecord["state"] = blocked || failureIsNewer ? "attention"
      : inferenceAt && provider.inferenceModel ? "observed"
      : provider.hasKey ? "saved" : "unavailable";
    const toolSupport = profile?.supportsTools === true ? "Catalogue declares tool calling"
      : profile?.supportsTools === false ? "Catalogue declares no tool calling"
      : "Tool capability unconfirmed";
    const inference = inferenceAt && provider.inferenceModel
      ? "Last successful inference receipt: " + txt(provider.inferenceModel, 180) + " at " + inferenceAt
      : "No confirmed successful inference receipt";
    const statusText = failureIsNewer ? inferenceAt ? "Latest provider attempt failed after the last successful inference" : "Latest provider attempt failed; successful inference is not confirmed"
      : blocked ? "Provider needs attention"
      : provider.hasKey ? "Credential saved; live readiness not implied"
      : "No usable saved credential";
    const detail = [
      statusText,
      model ? "Selected model: " + model : "No model selected",
      checkedAt ? "Catalogue checked: " + checkedAt : "Catalogue not checked",
      inference,
      toolSupport,
      latestExecution?.outcome ? "Latest model execution record: " + latestExecution.outcome : "",
    ].filter(Boolean).join(" · ");
    return {
      id: "provider:" + provider.id,
      world: "models",
      source: "durable:provider",
      name: txt(provider.label, 120) || "Saved AI provider",
      state,
      detail: detail.slice(0, 1000),
      at: inferenceAt || checkedAt || failedAt,
      href: "/?section=connected#owner-api-connect",
      facts: [
        { label: "Configuration", value: provider.hasKey ? "Credential saved" : "Unavailable" },
        { label: "Selected model", value: model || "Not selected" },
        { label: "Inference", value: inferenceAt && provider.inferenceModel ? "Receipt recorded" : "Not verified" },
        { label: "Tool calling", value: profile?.supportsTools === true ? "Catalogue-supported" : profile?.supportsTools === false ? "Unsupported" : "Unconfirmed" },
      ],
    };
  });
}

/** Environment-managed providers are separate from user-saved BYOK records. The catalogue cannot verify inference. */
export function projectEnvironmentProviderRecords(catalogs: readonly EnvironmentModelCatalog[]): NexusRecord[] {
  const labels: Record<EnvironmentModelCatalog["provider"], string> = {
    grok: "Grok / xAI",
    groq: "Groq",
    openai: "OpenAI",
    anthropic: "Anthropic",
    gemini: "Gemini",
    openrouter: "OpenRouter",
    ollama: "Ollama",
  };
  return catalogs.map(catalog => {
    const attention = catalog.state === "unavailable" || catalog.state === "stale";
    const state: NexusRecord["state"] = attention ? "attention"
      : catalog.configured ? "saved" : "unavailable";
    const discovery = catalog.state === "catalogued" ? catalog.models.length + " models listed"
      : catalog.state === "stale" ? "Catalogue stale"
      : catalog.state === "unavailable" ? "Catalogue unavailable"
      : catalog.state === "unconfigured" ? "Not configured"
      : catalog.configured ? "Not checked" : "Not configured";
    return {
      id: "environment-provider:" + catalog.provider,
      world: "models",
      source: "environment:provider",
      name: labels[catalog.provider],
      state,
      detail: (catalog.configured ? "Server credential or endpoint configured" : "Not configured")
        + " · " + discovery
        + " · successful inference not verified by this catalogue",
      at: stamp(catalog.checkedAt),
      href: "/?section=settings&pane=connections",
      facts: [
        { label: "Configuration", value: catalog.configured ? "Configured" : "Unavailable" },
        { label: "Discovery", value: discovery },
        { label: "Successful inference", value: "Not verified by catalogue" },
      ],
    };
  });
}

/** Registry state is the last persisted discovery state, not proof a tool can be invoked now. */
export function projectMcpHealthRecords(connections: readonly PublicConnection[]): NexusRecord[] {
  return connections.slice(0, 80).map(connection => {
    const operations = connection.operations ?? [];
    const compatible = operations.filter(operation => operation.compatible && operation.inputSchema);
    const readOnly = compatible.filter(operation =>
      connection.kind === "http" ? connection.method === "GET" : operation.annotations?.readOnlyHint === true);
    const problem = !connection.enabled ? "disabled"
      : connection.state === "unauthorized" ? "credentials rejected"
      : connection.state === "failed" ? "last discovery failed"
      : connection.state === "incompatible" ? "no compatible tool schema"
      : connection.state === "ready" ? "previous discovery completed"
      : connection.state === "missing_config" ? "configuration missing"
      : "not checked";
    const state: NexusRecord["state"] = connection.state === "unauthorized" || connection.state === "failed"
      || connection.state === "incompatible" || connection.state === "missing_config" ? "attention"
      : connection.enabled === false ? "saved" : "unknown";
    return {
      id: "mcp:" + connection.id,
      world: "connections",
      source: "durable:mcp",
      name: txt(connection.label, 120) || "MCP connection",
      state,
      detail: problem + " · " + compatible.length + " compatible tool definitions · " + readOnly.length
        + " explicitly read-only · invocation has not been verified by this registry projection",
      at: null,
      href: "/?section=connected",
      capabilities: readOnly.map(operation => txt(operation.name, 80)).slice(0, 24),
      facts: [
        { label: "Connection", value: connection.enabled === false ? "Disabled" : problem },
        { label: "Tool definitions", value: String(compatible.length) },
        { label: "Read-only tools", value: String(readOnly.length) },
        { label: "Last invocation", value: "No invocation receipt in registry" },
      ],
    };
  });
}

/** Bounded, owner-filtered read adapters. Never select secrets, prompts, shell commands or browser URLs. */
export async function readNexusSupplement(sql:Sql,owner:string,now:number,workspace?:unknown,workspaceReadable=true){
  const sources = [
    ["Owner-saved AI providers",async()=>{
      const providers=await listAiProviders(owner,{sql});
      return {records:projectProviderHealthRecords(providers),partial:providers.length>80};
    }],
    ["Environment provider catalogue",async()=>{
      const catalogs=await listEnvironmentModelCatalogs(owner,{sql});
      return {records:projectEnvironmentProviderRecords(catalogs),partial:false};
    }],
    ["Owner MCP and HTTP connections",async()=>{
      const connections=await listCustomConnections(sql,owner);
      return {records:projectMcpHealthRecords(connections),partial:connections.length>80};
    }],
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
        ...financial.ledger.slice(0,60).map(r=>({id:"financial:"+r.id,world:"finance",source:"durable:financial",recordedProvider:txt(r.provider)||undefined,projectId:r.projectId??undefined,cost:{actualMicros:r.actualMicros??null,reservedMicros:r.reservedMicros??null,basis:txt(r.costBasis)},name:txt(r.provider)+" · "+txt(r.model),state:r.state==="unknown"?"attention" as const:r.state==="settled"?"observed" as const:"saved" as const,detail:r.state+" · Reserved "+usd(r.reservedMicros)+" · Actual "+(r.actualMicros==null?"unknown":usd(r.actualMicros))+" · "+r.costBasis,at:r.updatedAt,href:"/?section=settings&pane=usage"})),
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
