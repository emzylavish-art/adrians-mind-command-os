import { useCallback,useEffect,useMemo,useRef,useState } from "react";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { getBearerToken } from "@/lib/auth/client";
import { ownerConnections,nexusCommand,type DashboardConnection } from "@/lib/mind/dashboard/owner-connections";
import { setExecutionHalt,paperclipStatus } from "@/lib/mind/server";
import { notifyNexusChanged } from "@/lib/mind/dashboard/nexus-notify";
import type { NexusAction } from "@/lib/mind/dashboard/nexus-actions";
import type { OperationalHealth } from "@/lib/mind/dashboard/operational-health";
import type { HaltSnapshot } from "@/lib/mind/halt.server";
import { NEXUS_WORLDS,NEXUS_REFRESH_MS,NEXUS_INVALIDATE,makeNexusScene,nexusPath,type NexusInventory,type NexusRecord,type NexusState,type NexusRelationship } from "@/lib/mind/dashboard/nexus-data";
import { useDashboardStatus } from "./dashboard-3d/use-dashboard-status";
import { useWorkspaceGraph } from "./dashboard-3d/use-workspace-graph";
import { NexusCanvas } from "./dashboard-3d/nexus-canvas";
import { useNexusWatch } from "./dashboard-3d/use-nexus-watch";
import "./dashboard-3d/nexus.css";

type Supplement={records:NexusRecord[];unavailable:string[];partial:string[]};
type Snapshot={health:OperationalHealth|null;inventory:NexusInventory|null;control:HaltSnapshot|null;connections:DashboardConnection[];unavailable:string[];partial:string[];supplement:NexusRecord[];workspaceRevision:string|null;checkedAt:string};
type HealthReply={ok:boolean;ownerId?:string;health?:OperationalHealth;inventory?:NexusInventory;control?:HaltSnapshot;supplement?:Supplement;workspaceRevision?:string|null};
const fmt=(value:string|null|undefined)=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString():"Not recorded";
const colors:Record<NexusState,string>={observed:"#34d399",active:"#67e8f9",attention:"#fbbf24",unavailable:"#fb7185",unknown:"#94a3b8",saved:"#78a9ff"};
const stateNames:Record<NexusState,string>={observed:"Observed evidence",active:"Recorded active",attention:"Needs attention",unavailable:"Unavailable",unknown:"Unverified",saved:"Saved record"};
const runtimeState:Record<string,NexusState>={observed:"observed",needs_attention:"attention",unavailable:"unavailable",unverified:"unknown"};
const healthWorld:Record<string,string>={storage:"infrastructure",connected_execution:"intelligence",worker:"automations",voice:"voice",notion:"knowledge"};
function useNexusSnapshot(ownerId:string|null){
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[busy,setBusy]=useState(Boolean(ownerId)),[revision,setRevision]=useState(0);
  const refresh=useCallback(()=>setRevision(n=>n+1),[]);
  useEffect(()=>{
    if(!ownerId){setBusy(false);setSnapshot(null);return;}
    let active=true,inFlight=false,queued=false;let controller:AbortController|null=null;let timer:ReturnType<typeof setTimeout>|null=null;
    const load=async()=>{
      if(!active||document.hidden)return;
      if(inFlight){queued=true;return;}
      inFlight=true;setBusy(true);const bearer=getBearerToken();controller=new AbortController();const signal=controller.signal;
      const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller?.abort();reject(Error("Read timed out"));},15000);});
      const healthRead=async()=>{
        const response=await fetch("/api/mind/dashboard/health",{credentials:"include",cache:"no-store",signal,headers:bearer?{authorization:"Bearer "+bearer}:{}});
        if(!response.ok)throw Error("Health unavailable");const value=await response.json() as HealthReply;
        if(!value.ok||value.ownerId!==ownerId||!value.health||!Array.isArray(value.health.components)||!value.inventory||!Array.isArray(value.inventory.records)||!value.control)throw Error("Account source invalid");return value;
      };
      const connectionRead=async()=>{const value=await ownerConnections();if(value.ownerId!==ownerId||!Array.isArray(value.connections)||!Array.isArray(value.unavailable))throw Error("Owner changed");return value;};
      try{
        const [h,c]=await Promise.allSettled([Promise.race([healthRead(),deadline]),Promise.race([connectionRead(),deadline])]);
        if(!active)return;if(bearer!==getBearerToken()){setSnapshot(null);return;}
        const unavailable=c.status==="fulfilled"?[...c.value.unavailable]:["Connections"];
        if(h.status==="rejected")unavailable.push("Owner inventory and operational health");
        else if(!h.value.inventory?.readable)unavailable.push("Saved workspace");
        const supplement=h.status==="fulfilled"?h.value.supplement:undefined;
        if(supplement&&Array.isArray(supplement.unavailable))unavailable.push(...supplement.unavailable);
        else if(h.status==="fulfilled")unavailable.push("Durable auxiliary sources");
        setSnapshot({health:h.status==="fulfilled"?h.value.health??null:null,inventory:h.status==="fulfilled"?h.value.inventory??null:null,control:h.status==="fulfilled"?h.value.control??null:null,connections:c.status==="fulfilled"?c.value.connections:[],unavailable,partial:supplement?.partial??[],supplement:supplement?.records??[],workspaceRevision:h.status==="fulfilled"?h.value.workspaceRevision??null:null,checkedAt:new Date().toISOString()});
      }finally{if(timer)clearTimeout(timer);inFlight=false;if(active){setBusy(false);if(queued){queued=false;void load();}}}
    };
    const visible=()=>{if(!document.hidden)void load();};
    let notifyTimer:ReturnType<typeof setTimeout>|null=null;
    let lastChangeCheck=0;
    const changed=()=>{if(notifyTimer)clearTimeout(notifyTimer);const delay=Math.max(650,5500-(Date.now()-lastChangeCheck));notifyTimer=setTimeout(()=>{lastChangeCheck=Date.now();void load();},delay);};
    const channel=typeof BroadcastChannel==="function"?new BroadcastChannel(NEXUS_INVALIDATE):null;
    if(channel)channel.onmessage=changed;
    window.addEventListener(NEXUS_INVALIDATE,changed);window.addEventListener("focus",visible);document.addEventListener("visibilitychange",visible);
    void load();const interval=window.setInterval(load,NEXUS_REFRESH_MS);
    return()=>{active=false;controller?.abort();if(timer)clearTimeout(timer);if(notifyTimer)clearTimeout(notifyTimer);window.clearInterval(interval);channel?.close();window.removeEventListener(NEXUS_INVALIDATE,changed);window.removeEventListener("focus",visible);document.removeEventListener("visibilitychange",visible);};
  },[ownerId,revision]);
  return {snapshot,busy,refresh};
}

function EmergencyControl({ownerId,control,onRefresh}:{ownerId:string;control:HaltSnapshot|null;onRefresh:()=>void}){
  const [confirm,setConfirm]=useState<"stop"|"resume"|null>(null),[pending,setPending]=useState(false),[notice,setNotice]=useState("");
  const mounted=useRef(true);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const known=control?.state==="on"||control?.state==="off";
  async function apply(){
    if(!confirm||pending)return;const on=confirm==="stop";
    if(!on&&(!known||control?.state!=="on"||!control.revision)){setNotice("Resume refused until current stop state is verified.");return;}
    setPending(true);setNotice("");
    try{
      const result=await setExecutionHalt({data:{on,ownerId,...(!on&&control?.revision?{expectedRevision:control.revision}:{})}});
      if(!mounted.current)return;
      if(!result.ok){setNotice(result.error);return;}
      setConfirm(null);setNotice(result.halted?"Server stop acknowledged. Already-dispatched work may still have unknown outcomes.":"Server stop cleared. Previously cancelled operations are not automatically restarted.");
      notifyNexusChanged();
    }catch{if(mounted.current)setNotice("No acknowledgment received. The outcome is unknown; refresh before retrying.");}
    finally{if(mounted.current){setPending(false);onRefresh();}}
  }
  return <div className="nexus-panel" data-testid="nexus-emergency-control"><h2>Emergency control</h2><p className="nexus-muted">Server protection: <strong>{control?.state==="on"?"Engaged":control?.state==="off"?"Not engaged":"Unverified"}</strong>. Device and already-dispatched outcomes are separate.</p>
    <div className="nexus-buttons"><button type="button" className="nexus-stop" disabled={pending||control?.state==="on"} onClick={()=>setConfirm("stop")}>Emergency stop</button>{control?.state==="on"&&<button type="button" disabled={pending||!control.revision} onClick={()=>setConfirm("resume")}>Review resume</button>}</div>
    {confirm&&<div className="nexus-confirm" role="group" aria-label="Confirm emergency action"><strong>{confirm==="stop"?"Stop new protected operations?":"Clear server emergency stop?"}</strong><p className="nexus-muted">{confirm==="stop"?"Engages the existing durable account halt and requests cancellation where supported. It cannot reverse external actions already sent.":"This permits new authorized operations. Cancelled work must be reviewed separately."}</p><div className="nexus-buttons"><button type="button" className={confirm==="stop"?"nexus-stop":""} disabled={pending} onClick={()=>void apply()}>{pending?"Awaiting acknowledgment…":confirm==="stop"?"Confirm stop":"Confirm resume"}</button><button type="button" disabled={pending} onClick={()=>setConfirm(null)}>Cancel</button></div></div>}
    {notice&&<p role="status" className="nexus-muted">{notice}</p>}
  </div>;
}


const commandNames:Record<NexusAction,string>={queue_agent:"Queue new task",pause_run:"Pause run",resume_run:"Resume run",cancel_run:"Cancel run",disable_schedule:"Disable schedule",enable_schedule:"Enable schedule"};
function RecordCommands({record,ownerId,revision,control,onRefresh}:{record:NexusRecord;ownerId:string;revision:string|null;control:HaltSnapshot|null;onRefresh:()=>void}){
  const [review,setReview]=useState<{action:NexusAction;revision:string}|null>(null),[goal,setGoal]=useState(""),[pending,setPending]=useState(false),[notice,setNotice]=useState("");
  const mounted=useRef(true);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const positive=(action:NexusAction)=>["queue_agent","resume_run","enable_schedule"].includes(action);
  const blocked=(action:NexusAction)=>!revision||pending||positive(action)&&control?.state!=="off";
  async function submit(){
    if(!review||blocked(review.action)||review.revision!==revision)return;
    setPending(true);setNotice("");
    try{
      const result=await nexusCommand({data:{ownerId,revision:review.revision,action:review.action,id:record.id.slice(record.id.indexOf(":")+1),goal:review.action==="queue_agent"?goal:undefined,confirmation:"reviewed"}});
      if(!mounted.current)return;
      if(!result.ok){setNotice(result.error);setReview(null);return;}
      setNotice(result.message);setGoal("");setReview(null);notifyNexusChanged();
    }catch{if(mounted.current){setNotice("No command acknowledgment received. Refresh and reconcile before retrying.");setReview(null);}}
    finally{if(mounted.current){setPending(false);onRefresh();}}
  }
  return <div className="nexus-panel" data-testid="nexus-record-controls"><h2>Operational controls</h2><p className="nexus-muted">Commands change the saved workspace through its existing owner and revision policies. New provider calls and external approvals are not bypassed.</p>
    <div className="nexus-buttons">{record.actions?.map(action=><button type="button" key={action} disabled={blocked(action)} onClick={()=>{if(revision){setReview({action,revision});setNotice("");}}}>{commandNames[action]}</button>)}</div>
    {!revision&&<p className="nexus-muted">Refresh the saved revision to issue commands.</p>}
    {review&&<div className="nexus-confirm" data-nexus-review role="group" aria-label="Review command"><strong>{commandNames[review.action]} · {record.name}</strong>{review.action==="queue_agent"&&<label className="nexus-muted">Task instruction<textarea aria-label="Task instruction" value={goal} maxLength={2000} onChange={e=>setGoal(e.target.value)} rows={4}/></label>}
    <p className="nexus-muted">{review.revision!==revision?"The saved workspace changed. Cancel and review again.":"Review the exact action. Existing authorization, budgets, stop and execution policies remain in effect."}</p>
    <div className="nexus-buttons"><button type="button" disabled={blocked(review.action)||review.revision!==revision||review.action==="queue_agent"&&!goal.trim()} onClick={()=>void submit()}>{pending?"Awaiting acknowledgment…":"Confirm command"}</button><button type="button" disabled={pending} onClick={()=>setReview(null)}>Cancel</button></div></div>}
    {notice&&<p className="nexus-muted" role="status">{notice}</p>}</div>;
}

function NexusWorkspace({ownerId}:{ownerId:string|null}){
  const {snapshot,busy,refresh}=useNexusSnapshot(ownerId);
  const watchMode=useNexusWatch(ownerId);
  const fleet=useDashboardStatus();const notion=useWorkspaceGraph();
  const publicData=fleet.state.status==="ready"?fleet.state.data:null;
  const [navigation,setNavigation]=useState<string[]>(["nexus"]),[query,setQuery]=useState(""),[graphics,setGraphics]=useState(true);
  const destination=navigation[navigation.length-1]??"nexus";
  const positions=useRef(new Map<string,{x:number;y:number;z:number}>());
  const heading=useRef<HTMLHeadingElement>(null);
  const [visited,setVisited]=useState(false);
  const [paperclip,setPaperclip]=useState<Awaited<ReturnType<typeof paperclipStatus>>|null>(null),[paperclipBusy,setPaperclipBusy]=useState(false);
  const paperclipGuard=useRef(true);useEffect(()=>{paperclipGuard.current=true;return()=>{paperclipGuard.current=false;};},[]);
  const refreshPaperclip=async()=>{if(!ownerId||paperclipBusy)return;setPaperclipBusy(true);try{const result=await paperclipStatus();if(paperclipGuard.current)setPaperclip(result);}catch{if(paperclipGuard.current)setPaperclip({state:"unavailable",message:"Paperclip status was not confirmed.",agents:[],runs:[],checkedAt:new Date().toISOString()});}finally{if(paperclipGuard.current)setPaperclipBusy(false);}};
  const records=useMemo(()=>{
    const rows:NexusRecord[]=[...(snapshot?.supplement??[]),...(snapshot?.inventory?.records??[])];
    for(const c of snapshot?.connections??[]){
      const provider=c.id.startsWith("provider/"),isNotion=c.id.startsWith("notion/"),isMcp=c.id.startsWith("mcp/");
      rows.push({id:"connection:"+c.id,world:provider?"models":isNotion?"knowledge":"connections",name:c.name,state:/attention|error|failed|expired|disabled|missing|unavailable/i.test(c.status)?"attention":"saved",detail:c.status+" · "+c.detail+" · Saved configuration is not runtime proof.",at:null,href:provider?"/?section=connected#owner-api-connect":isMcp?"/?section=tools":"/?section="+c.section+"#connection-"+encodeURIComponent(isNotion?"notion":c.id)});
    }
    for(const c of snapshot?.health?.components??[])rows.push({id:"runtime:"+c.id,world:healthWorld[c.id]??"infrastructure",name:c.label,state:runtimeState[c.state]??"unknown",detail:c.detail+" · Basis: "+c.basis,at:c.lastVerifiedAt});
    for(const source of snapshot?.unavailable??[])rows.push({id:"unavailable:"+source,world:source.includes("connection")||source==="Connections"?"connections":"infrastructure",name:source,state:"unavailable",detail:"Source read failed; current state is unknown.",at:null});
    if(publicData){
      for(const bot of publicData.bots)rows.push({id:"lane:"+bot.id,world:"infrastructure",name:bot.name,state:bot.health==="blocked"||bot.health==="stalled"?"attention":"saved",detail:"Development telemetry only: "+bot.reason,at:bot.lastActivityAt});
      for(const c of publicData.commits.slice(0,25))rows.push({id:"commit:"+c.sha,world:"infrastructure",name:c.subject,state:"saved",detail:"Recorded development commit · "+c.branch,at:c.date});
    }
    if(ownerId&&notion.scope&&notion.graph){
      for(const page of notion.graph.pages)rows.push({id:"notion:"+page.id,world:"knowledge",name:page.title||"Notion page",state:"saved",detail:"Granted Notion "+page.kind+" metadata",at:page.lastEdited,href:"/?section=connected#connection-notion",parent:page.parentId?"notion:"+page.parentId:undefined});
    }
    if(ownerId&&paperclip){
      rows.push({id:"paperclip:status",world:"agents",name:"Paperclip runtime",state:paperclip.state==="connected"?"observed":paperclip.state==="unavailable"?"unavailable":"unknown",detail:paperclip.message+" · On-demand read, not continuous health.",at:paperclip.checkedAt,href:"/?section=agents"});
      if(paperclip.state==="connected"){
        for(const agent of paperclip.agents)rows.push({id:"paperclip-agent:"+agent.id,world:"agents",name:agent.name,state:agent.status==="running"?"active":agent.status==="error"?"attention":"saved",detail:"Paperclip recorded state: "+agent.status+" · "+agent.role,at:paperclip.checkedAt,href:"/?section=agents"});
        for(const run of paperclip.runs)rows.push({id:"paperclip-run:"+run.id,world:"agents",name:"Paperclip heartbeat · "+run.status,state:run.status==="running"?"active":run.status==="failed"?"attention":run.status==="succeeded"?"observed":"saved",detail:"Heartbeat status: "+run.status,at:run.finishedAt??run.startedAt,parent:"paperclip-agent:"+run.agentId,href:"/?section=agents"});
      }
    }
    if(ownerId){
      const links=[["connections","Tools","/?section=tools"],["connections","Skills","/?section=skills"],["intelligence","Research","/?section=research"],["intelligence","Intelligence workspace","/?section=code"],["models","GPT wrapper","/gpt-wrapper"],["controls","Account settings","/?section=settings"],["knowledge","Library","/?section=files"]];
      for(const [world,name,href] of links)rows.push({id:"feature:"+href,world,name,state:"unknown",detail:"Native feature link; live capability is not verified by this record.",at:null,href});
    }
    const seen=new Set<string>();return rows.filter(r=>{if(seen.has(r.id))return false;seen.add(r.id);return true;});
  },[snapshot,publicData,ownerId,notion.scope,notion.graph,paperclip]);
  const totals=useMemo(()=>{const result={...(snapshot?.inventory?.totals??{})};const initialIds=new Set(snapshot?.inventory?.records.map(r=>r.id)??[]);for(const r of records)if(!initialIds.has(r.id))result[r.world]=(result[r.world]??0)+1;return result;},[records,snapshot]);
  const relationships=useMemo<NexusRelationship[]>(()=>[
    ...(publicData?.constellationEdges??[]).map(e=>({source:"lane:"+e.from,target:"lane:"+e.to})),
    ...(ownerId&&notion.scope&&notion.graph?notion.graph.edges.map(e=>({source:"notion:"+e.from,target:"notion:"+e.to})):[]),
    ...records.filter(r=>r.parent).map(r=>({source:r.parent!,target:r.id}))
  ],[publicData,ownerId,notion.scope,notion.graph,records]);
  const canonical=nexusPath(records,destination),current=canonical[canonical.length-1]??"nexus";
  const missing=destination!=="nexus"&&current==="nexus";
  const path=navigation;
  const scene=useMemo(()=>makeNexusScene(records,current,totals,relationships),[records,current,totals,relationships]);
  const root=scene.nodes[0];const isRoot=current==="nexus";
  const navigate=(id:string)=>{const p=nexusPath(records,id);const next=p[p.length-1];if(next===current&&!missing)return;setNavigation(prev=>next==="nexus"?["nexus"]:prev.includes(next)?prev.slice(0,prev.indexOf(next)+1):[...prev,next]);setQuery("");setVisited(true);};
  const back=()=>{setNavigation(prev=>prev.length>1?prev.slice(0,-1):["nexus"]);setQuery("");setVisited(true);};
  useEffect(()=>{if(visited)heading.current?.focus({preventScroll:true});},[current,visited]);
  useEffect(()=>{const handler=(event:KeyboardEvent)=>{if(event.key==="Escape"&&navigation.length>1&&!(event.target instanceof HTMLInputElement)&&!(event.target instanceof HTMLTextAreaElement)&&!document.querySelector("[data-nexus-review]"))back();};document.addEventListener("keydown",handler);return()=>document.removeEventListener("keydown",handler);},[navigation.length]);
  const filtered=useMemo(()=>{
    const q=query.trim().toLowerCase();
    if(q)return [...NEXUS_WORLDS.map(w=>({id:w.id,name:w.name,detail:w.description,state:"unknown" as NexusState,color:w.color})),...records].filter(r=>(r.name+" "+r.detail+" "+r.id).toLowerCase().includes(q)).slice(0,100);
    if(isRoot)return scene.nodes.slice(1);
    return NEXUS_WORLDS.some(w=>w.id===current)?records.filter(r=>r.world===current):scene.nodes.slice(1);
  },[query,records,current,isRoot,scene]);
  const metrics=snapshot?.health?.metrics;const readable=snapshot?.inventory?.readable===true;
  const counts=[["Saved connections",snapshot&&!snapshot.unavailable.includes("Connections")?String(snapshot.connections.length):"—","Saved authorizations and configurations"],["Recorded operations",readable&&metrics?String(metrics.acknowledged):"—","Acknowledgments · retained 24h"],["Needs attention",String(records.filter(r=>r.state==="attention"||r.state==="unavailable").length),"Visible records; not entire-system health"],["Verified objectives",readable&&metrics?String(metrics.verifiedObjectives):"—","Explicit verification · retained 24h"]];
  const selectedRecent=records.filter(r=>r.at&&(isRoot||r.world===root.world)).sort((a,b)=>(b.at??"").localeCompare(a.at??"")).slice(0,8);
  return <section className="nexus-root" data-testid="command-nexus"><div className="nexus-frame">
    <header className="nexus-header"><div><div className="nexus-kicker">ADRIAN'S MIND OS / OPERATIONS</div><h1 ref={heading} tabIndex={-1}>{isRoot?"Command Nexus":root.name+" World"}</h1><p className="nexus-muted">{isRoot?"One connected operational map. Enter a world to inspect evidence and controls.":root.detail}</p></div><div className="nexus-buttons"><button type="button" disabled={busy||fleet.refreshing} onClick={()=>{refresh();void fleet.refresh();if(ownerId)notion.refresh();}}>{busy||fleet.refreshing?"Checking…":"Refresh"}</button><button type="button" aria-pressed={graphics} onClick={()=>setGraphics(v=>!v)}>{graphics?"List mode":"3D mode"}</button><a className="nexus-action" href="/">AI workspace</a></div></header>
    <nav className="nexus-crumbs" aria-label="World navigation">{path.length>1&&<button type="button" onClick={back} data-testid="nexus-back">← Back</button>}{path.map((id,i)=><span key={id}>{i>0?" / ":""}{i===path.length-1?<strong>{id==="nexus"?"Nexus":missing?"Record unavailable":root.name}</strong>:<button type="button" onClick={()=>navigate(id)}>{id==="nexus"?"Nexus":NEXUS_WORLDS.find(w=>w.id===id)?.name??records.find(r=>r.id===id)?.name??"Record"}</button>}</span>)}</nav>
    <div className="nexus-panel"><div className="nexus-header"><div><h3>Data freshness</h3><p role="status" className="nexus-muted">{ownerId?(busy?"Checking account sources…":snapshot?"Last attempted check "+fmt(snapshot.checkedAt):"No account snapshot received"):"Public development view · sign in for private operations"} · 20-second backup polling while visible · {watchMode==="connected"?"Database change stream connected":watchMode==="connecting"?"Connecting change stream":"Polling fallback"} · browser write notifications.</p>{publicData&&<p className="nexus-muted">Development snapshot {fmt(publicData.generatedAt)} · {fleet.state.status==="ready"&&fleet.state.stale?"Last good response, stale":"Received response; individual sources may be historical"}</p>}{snapshot?.health?.revision&&<p className="nexus-muted">Production revision {snapshot.health.revision.slice(0,12)}</p>}{ownerId&&notion.summary&&<p className="nexus-muted">Notion: {notion.summary}</p>}</div><input className="nexus-search" aria-label="Search worlds and records" placeholder="Search any loaded world or record…" value={query} onChange={e=>setQuery(e.target.value)}/></div>{snapshot?.unavailable.length? <p role="status" className="nexus-muted">Unavailable sources: {snapshot.unavailable.join(", ")}. Missing is not healthy or zero.</p>:null}{snapshot?.partial.length?<p className="nexus-muted">Bounded recent records: {snapshot.partial.join(", ")}. Open the native workspace for full history.</p>:null}{missing&&<p role="alert">The selected record is no longer in the loaded sources. Use Back or refresh; its data has not been fabricated.</p>}{!ownerId&&<a className="nexus-action" href="/login?next=%2Fdashboard">Sign in to unlock operations</a>}</div>
    <div className="nexus-stats">{counts.map(([name,value,detail])=><div className="nexus-stat" key={name}><span className="nexus-muted">{name}</span><strong>{value}</strong><span className="nexus-muted">{detail}</span></div>)}</div>
    <div className="nexus-grid"><div style={{display:"grid",gap:14,minWidth:0}}>
      {graphics&&<NexusCanvas scene={scene} world={current} onEnter={navigate} viewPositions={positions}/>}
      <div className="nexus-panel"><h2>{query?"Search results":isRoot?"Enter a world":root.kind==="core"&&NEXUS_WORLDS.some(w=>w.id===current)?"World records":"Related records"}</h2><div className="nexus-legend">{Object.entries(stateNames).map(([state,name])=><span key={state}><i className="nexus-indicator" style={{background:colors[state as NexusState]}}/>{name}</span>)}</div>
      {!isRoot&&!query&&<p className="nexus-muted">{filtered.length} loaded records{(totals[current]??0)>filtered.length?" · "+totals[current]+" retained source records; open the native workspace for the remainder.":""}. The 3D scene shows at most 48 records to protect device performance.</p>}
      <div className="nexus-records">{filtered.slice(0,100).map(row=><button type="button" className="nexus-record" key={row.id} onClick={()=>navigate(row.id)} data-testid={"nexus-enter-"+row.id}><span className="nexus-record-title"><i className="nexus-indicator" style={{background:colors[row.state]}}/>{row.name}</span><small>{stateNames[row.state]}{"count" in row&&typeof row.count==="number"?" · "+row.count+" records":""}</small></button>)}</div>
      {!filtered.length&&<p className="nexus-muted">{query?"No loaded records match.": "No additional records available from current sources. Open the native workspace for unsupported or unmeasured data."}</p>}</div>
    </div><aside className="nexus-side">
      <div className="nexus-panel"><h2>{isRoot?"Operational visibility":"World information"}</h2><p className="nexus-muted">{isRoot?"Colour indicates observed, saved, unavailable or unverified evidence, not simulated traffic.":root.detail}</p>{!isRoot&&<p className="nexus-muted">{stateNames[root.state]} · Last record time {fmt(root.at)}</p>}{root.href&&ownerId&&<a href={root.href} className="nexus-action">Open native controls</a>}{isRoot&&ownerId&&<div className="nexus-buttons"><a className="nexus-action" href="/?section=agents">Manage agents</a><a className="nexus-action" href="/?section=scheduled">Schedules</a><a className="nexus-action" href="/?section=connected">Connections</a></div>}</div>
      {ownerId&&root.world==="agents"&&<div className="nexus-panel"><h2>Paperclip runtime</h2><p className="nexus-muted">{paperclip?paperclip.message+" · "+fmt(paperclip.checkedAt):"On-demand check of the explicitly authorised Paperclip company. No inference or task is started."}</p><button type="button" disabled={paperclipBusy} onClick={()=>void refreshPaperclip()}>{paperclipBusy?"Checking…":"Check Paperclip"}</button></div>}
      {ownerId&&root.actions?.length? <RecordCommands key={root.id} record={root} ownerId={ownerId} revision={snapshot?.workspaceRevision??null} control={snapshot?.control??null} onRefresh={refresh}/>:null}
      {ownerId&&<EmergencyControl ownerId={ownerId} control={snapshot?.control??null} onRefresh={refresh}/>}
      <div className="nexus-panel"><h2>Attention</h2><div className="nexus-list">{records.filter(r=>r.state==="attention"||r.state==="unavailable").slice(0,12).map(row=><button type="button" key={row.id} onClick={()=>navigate(row.id)} style={{justifyContent:"flex-start",textAlign:"left"}}><i className="nexus-indicator" style={{background:colors[row.state]}}/>{row.name}</button>)}{!records.some(r=>r.state==="attention"||r.state==="unavailable")&&<p className="nexus-muted">No alerts in the loaded records. Unmeasured services may still need attention.</p>}</div></div>
      <div className="nexus-panel"><h2>Recent evidence</h2><div className="nexus-list">{selectedRecent.map(row=><div className="nexus-event" key={row.id}><button type="button" onClick={()=>navigate(row.id)} style={{justifyContent:"flex-start",textAlign:"left"}}>{row.name}</button><span className="nexus-muted">{fmt(row.at)} · {stateNames[row.state]}</span></div>)}{!selectedRecent.length&&<p className="nexus-muted">No timestamped evidence in this view.</p>}</div></div>
      <div className="nexus-panel"><h2>System boundaries</h2><p className="nexus-muted">Records reflect supported sources, not all device state, live trading positions or every provider request. Use native controls for actions that do not yet have a safe dashboard endpoint. No external provider requests are started by refresh.</p></div>
    </aside></div>
  </div></section>;
}
export function CommandNexus(){
  const {user,isPending,error,retry}=useCurrentUserState();
  if(isPending)return <p className="p-6 text-sm" role="status">Checking account session…</p>;
  if(error)return <div className="p-6" role="alert">Account verification failed. <button type="button" onClick={retry}>Retry session</button></div>;
  const owner=user&&!user.isDevFallback?user.id:null;
  return <NexusWorkspace key={JSON.stringify([owner,user?.sessionEpoch])} ownerId={owner}/>;
}
