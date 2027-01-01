import { lazy,memo,Suspense,useCallback,useEffect,useMemo,useRef,useState,type ComponentProps } from "react";
import { Activity,ArrowLeft,ArrowUpRight,Bot,Box,BrainCircuit,CalendarClock,ChartNoAxesCombined,ChevronDown,CircleAlert,Code2,Database,Eye,FolderOpen,Globe,Layers3,Link2,List,Maximize2,MessageSquare,Mic,Minimize2,Network,Pin,RefreshCw,Search,ShieldAlert,Target,Wallet,Workflow,Image as ImageIcon,Server,Send, type LucideIcon } from "lucide-react";
import { nexusEvidence, nexusHistoryBins, nexusFilter, nexusCoverage, nexusFreshness, nexusQueueSummary, type NexusFilter } from "@/lib/mind/dashboard/nexus-insights";
import { advanceNexusTrail,isNexusWorld,nexusViewStorageKey,normalizeNexusView,unavailableSelection } from "@/lib/mind/dashboard/nexus-navigation";
import { nexusRelativeDelay,nexusRelativeTime } from "@/lib/mind/dashboard/relative-time";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { getBearerToken } from "@/lib/auth/client";
import { ownerConnections,nexusCommand,searchNexusMetadata,type DashboardConnection } from "@/lib/mind/dashboard/owner-connections";
import { setExecutionHalt,paperclipStatus } from "@/lib/mind/server";
import { notifyNexusChanged } from "@/lib/mind/dashboard/nexus-notify";
import { isResourceAction,startsWork,type NexusAction } from "@/lib/mind/dashboard/nexus-actions";
import { bucketOperationalTrend, type OperationalHealth } from "@/lib/mind/dashboard/operational-health";
import type { HaltSnapshot } from "@/lib/mind/halt.server";
import { NEXUS_WORLDS,NEXUS_REFRESH_MS,NEXUS_INVALIDATE,makeNexusScene,nexusPath,nexusWorldState,publicDevelopmentRecords,type NexusInventory,type NexusRecord,type NexusState,type NexusRelationship } from "@/lib/mind/dashboard/nexus-data";
import { useDashboardStatus } from "./dashboard-3d/use-dashboard-status";
import { useWorkspaceGraph } from "./dashboard-3d/use-workspace-graph";
import type { NexusCameraPose } from "@/lib/mind/dashboard/nexus-visual-model";
import { NexusConstellation2D } from "./dashboard-3d/nexus-constellation-2d";
import { NexusPersistenceControls } from "./dashboard-3d/nexus-persistence-controls";
import { DashboardDesktopControlPanel } from "./dashboard-3d/desktop-control-panel";
import { NexusOperationsPanels, NexusBottomTelemetry } from "./dashboard-3d/nexus-operations-panels";
import { useNexusWatch } from "./dashboard-3d/use-nexus-watch";
import { NexusAnalyticsPanel,NexusAnalyticsSummary } from "./dashboard-3d/nexus-analytics-panel";
import { NexusIntegrityRing } from "./dashboard-3d/nexus-integrity-ring";
import { NexusScienceStrip } from "./dashboard-3d/nexus-science-strip";
import { NexusPulseRibbon } from "./dashboard-3d/nexus-pulse-ribbon";
import { NexusInspectorDrawer } from "./dashboard-3d/nexus-inspector-drawer";
import { NexusCausalDrawer } from "./dashboard-3d/nexus-causal-drawer";
import { NexusMinimap } from "./dashboard-3d/nexus-minimap";
import { NexusTimeScrubber } from "./dashboard-3d/nexus-time-scrubber";
import { downloadNexusBriefSvg } from "./dashboard-3d/nexus-brief-export";
import { NEXUS_JUMP_EVENT,NEXUS_VIEW_EVENT,type NexusViewAction } from "./os-shell-events";
import { DEFAULT_ANALYSIS_FILTER,matchNexusAnalytics,type NexusAnalyticsFilter,type NexusAnalyticsInput,type DimensionId } from "@/lib/mind/dashboard/nexus-analytics";
import { OsShellRail } from "./os-shell-rail";
import "./dashboard-3d/nexus.css";
/** The 3D scene is split out of the initial dashboard chunk; `three` itself already loads on demand inside the canvas. */
const NexusCanvasChunk=lazy(()=>import("./dashboard-3d/nexus-canvas").then(module=>({default:module.NexusCanvas})));
function NexusCanvas(props:ComponentProps<typeof NexusCanvasChunk>){
 return <Suspense fallback={<div className="nexus-muted" role="status" style={{minHeight:"260px",display:"flex",alignItems:"center",justifyContent:"center"}}>Loading 3D scene…</div>}><NexusCanvasChunk {...props}/></Suspense>;
}

type Supplement={records:NexusRecord[];unavailable:string[];partial:string[]};
type Snapshot={health:OperationalHealth|null;inventory:NexusInventory|null;control:HaltSnapshot|null;connections:DashboardConnection[];unavailable:string[];partial:string[];supplement:NexusRecord[];workspaceRevision:string|null;checkedAt:string};
type HealthReply={ok:boolean;ownerId?:string;health?:OperationalHealth;inventory?:NexusInventory;control?:HaltSnapshot;supplement?:Supplement;workspaceRevision?:string|null};
const fmt=(value:string|null|undefined)=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString():"Not recorded";
function KpiSparkline({values,label}:{values:number[]|null;label:string}){if(!values)return null;const max=Math.max(1,...values);const points=values.map((value,index)=>({x:3+index*(94/Math.max(1,values.length-1)),y:21-(value/max)*17}));const path=points.map((point,index)=>(index?"L":"M")+point.x.toFixed(1)+" "+point.y.toFixed(1)).join(" ");return <svg className="nexus-kpi-sparkline" viewBox="0 0 100 24" role="img" aria-label={label}><path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>;}
/** Restored directory filter must be one of the known evidence facets. */
const isNexusFilter=(value:unknown):value is NexusFilter=>value==="all"||value==="attention"||value==="active"||value==="observed"||value==="saved"||value==="unknown";
const colors:Record<NexusState,string>={observed:"#22d3ee",active:"#10b981",attention:"#f59e0b",unavailable:"#f43f5e",unknown:"#94a3b8",saved:"#22d3ee"};
const NEXUS_RING_NAMES=["Core","Cognitive","Edge"] as const;
function nexusRingLabel(worldId?:string|null){
  const world=NEXUS_WORLDS.find(item=>item.id===worldId);
  return world?`Ring ${world.ring} · ${NEXUS_RING_NAMES[world.ring-1]}`:"Unmapped";
}
const stateNames:Record<NexusState,string>={observed:"Observed evidence",active:"Recorded active",attention:"Needs attention",unavailable:"Unavailable",unknown:"Unverified",saved:"Saved record"};
const runtimeState:Record<string,NexusState>={observed:"observed",needs_attention:"attention",unavailable:"unavailable",unverified:"unknown"};
const healthWorld:Record<string,string>={storage:"infrastructure",connected_execution:"intelligence",worker:"automations",voice:"voice",notion:"knowledge"};
/** A single coalescing read scheduler for changes, polling, focus and manual refresh.
 * One source read is in flight at a time; no separate refresh timer can exhaust the
 * dashboard health endpoint's 12/minute owner rate limit.
 */
class NexusAccountChanged extends Error{}
function useNexusSnapshot(ownerId:string|null,live:boolean){
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[busy,setBusy]=useState(Boolean(ownerId)),[identityRejected,setIdentityRejected]=useState(false);
  const requestRef=useRef<()=>void>(()=>{});
  const refresh=useCallback(()=>{setIdentityRejected(false);requestRef.current();},[]);
  useEffect(()=>{setIdentityRejected(false);},[ownerId]);
  useEffect(()=>{
    if(!ownerId){setBusy(false);setSnapshot(null);requestRef.current=()=>{};return;}
    if(!live||identityRejected){setBusy(false);requestRef.current=()=>{};return;}
    let active=true,inFlight=false,queued=false,nextAllowedAt=0;
    let controller:AbortController|null=null,deadlineTimer:ReturnType<typeof setTimeout>|null=null,readTimer:ReturnType<typeof setTimeout>|null=null;
    const schedule=()=>{
      if(!active||document.hidden)return;
      if(inFlight){queued=true;return;}
      if(readTimer)return;
      readTimer=setTimeout(()=>{readTimer=null;void load();},Math.max(0,nextAllowedAt-Date.now()));
    };
    const load=async()=>{
      if(!active||document.hidden)return;
      if(inFlight){queued=true;return;}
      inFlight=true;nextAllowedAt=Date.now()+6000;setBusy(true);
      const bearer=getBearerToken();controller=new AbortController();const signal=controller.signal;
      const deadline=new Promise<never>((_,reject)=>{deadlineTimer=setTimeout(()=>{controller?.abort();reject(Error("Read timed out"));},15000);});
      const healthRead=async()=>{
        const response=await fetch("/api/mind/dashboard/health",{credentials:"include",cache:"no-store",signal,headers:bearer?{authorization:"Bearer "+bearer}:{}});
        if(response.status===401||response.status===403)throw new NexusAccountChanged("Account verification changed");
        if(response.status===429){nextAllowedAt=Math.max(nextAllowedAt,Date.now()+20000);throw Error("Health source is rate limited");}
        if(!response.ok)throw Error("Health unavailable");
        const value=await response.json() as HealthReply;
        if(value.ownerId!==ownerId)throw new NexusAccountChanged("Account verification changed");
        if(!value.ok||!value.health||!Array.isArray(value.health.components)||!value.inventory||!Array.isArray(value.inventory.records)||!value.control)throw Error("Account source invalid");
        return value;
      };
      const connectionRead=async()=>{
        const value=await ownerConnections();if(value.ownerId!==ownerId)throw new NexusAccountChanged("Account verification changed");
        if(!Array.isArray(value.connections)||!Array.isArray(value.unavailable))throw Error("Connection source invalid");
        return value;
      };
      try{
        const [h,c]=await Promise.allSettled([Promise.race([healthRead(),deadline]),Promise.race([connectionRead(),deadline])]);
        if(!active)return;
        if(bearer!==getBearerToken()||[h,c].some(result=>result.status==="rejected"&&result.reason instanceof NexusAccountChanged)){setSnapshot(null);setIdentityRejected(true);return;}
        if(h.status==="fulfilled"&&c.status==="fulfilled")setIdentityRejected(false);
        const unavailable=c.status==="fulfilled"?[...c.value.unavailable]:["Connections"];
        if(h.status==="rejected")unavailable.push("Owner inventory and operational health");
        else if(!h.value.inventory?.readable)unavailable.push("Saved workspace");
        const supplement=h.status==="fulfilled"?h.value.supplement:undefined;
        if(supplement&&Array.isArray(supplement.unavailable))unavailable.push(...supplement.unavailable);
        else if(h.status==="fulfilled")unavailable.push("Durable auxiliary sources");
        setSnapshot({health:h.status==="fulfilled"?h.value.health??null:null,inventory:h.status==="fulfilled"?h.value.inventory??null:null,control:h.status==="fulfilled"?h.value.control??null:null,connections:c.status==="fulfilled"?c.value.connections:[],unavailable,partial:supplement?.partial??[],supplement:supplement?.records??[],workspaceRevision:h.status==="fulfilled"?h.value.workspaceRevision??null:null,checkedAt:new Date().toISOString()});
      }finally{
        if(deadlineTimer)clearTimeout(deadlineTimer);deadlineTimer=null;inFlight=false;controller=null;
        if(active){setBusy(false);if(queued){queued=false;schedule();}}
      }
    };
    requestRef.current=schedule;
    const channel=typeof BroadcastChannel==="function"?new BroadcastChannel(NEXUS_INVALIDATE):null;
    if(channel)channel.onmessage=schedule;
    window.addEventListener(NEXUS_INVALIDATE,schedule);window.addEventListener("focus",schedule);document.addEventListener("visibilitychange",schedule);
    void load();const interval=window.setInterval(schedule,NEXUS_REFRESH_MS);
    return()=>{active=false;requestRef.current=()=>{};controller?.abort();if(deadlineTimer)clearTimeout(deadlineTimer);if(readTimer)clearTimeout(readTimer);window.clearInterval(interval);channel?.close();window.removeEventListener(NEXUS_INVALIDATE,schedule);window.removeEventListener("focus",schedule);document.removeEventListener("visibilitychange",schedule);};
  },[ownerId,live]);
  return {snapshot:identityRejected?null:snapshot,busy,refresh,identityRejected};
}

export type NexusLocalBridge={ownerId:string|null;halted:boolean;detail:string;pending:boolean;stop:()=>Promise<void>;resume:(revision?:string)=>Promise<void>;refreshWorkspace:()=>Promise<{ok:boolean;message:string}>};
function EmergencyControl({ownerId,control,onRefresh,local}:{ownerId:string;control:HaltSnapshot|null;onRefresh:()=>void;local?:NexusLocalBridge}){
  const [confirm,setConfirm]=useState<"stop"|"resume"|null>(null),[pending,setPending]=useState(false),[notice,setNotice]=useState("");
  const mounted=useRef(true);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const known=control?.state==="on"||control?.state==="off";
  const localBlocked=local?.halted===true;
  const stopInFlight=pending||local?.pending===true;
  async function apply(){
    if(!confirm||stopInFlight)return;const on=confirm==="stop";
    if(!on&&(!known||(!localBlocked&&control?.state!=="on")||!control?.revision)){setNotice("Resume refused until current stop state is verified.");return;}
    setPending(true);setNotice("");
    try{
      if(local){if(on)await local.stop();else await local.resume(control?.revision??undefined);if(mounted.current){setConfirm(null);setNotice("Workspace protection command returned. Verify the local and server states below; remote cancellation is separate.");notifyNexusChanged();}return;}
      const result=await setExecutionHalt({data:{on,ownerId,...(!on&&control?.revision?{expectedRevision:control.revision}:{})}});
      if(!mounted.current)return;
      if(!result.ok){setNotice(result.error);return;}
      setConfirm(null);setNotice(result.halted?"Server stop acknowledged. Already-dispatched work may still have unknown outcomes.":"Server stop cleared. Previously cancelled operations are not automatically restarted.");
      notifyNexusChanged();
    }catch{if(mounted.current)setNotice("No acknowledgment received. The outcome is unknown; refresh before retrying.");}
    finally{if(mounted.current){setPending(false);onRefresh();}}
  }
  return <div className="nexus-panel" data-testid="nexus-emergency-control"><h2>Emergency control</h2><p className="nexus-muted">Server protection: <strong>{control?.state==="on"?"Engaged":control?.state==="off"?"Not engaged":"Unverified"}</strong>. Device and already-dispatched outcomes are separate.</p>{local&&<p className="nexus-muted">This browser: <strong>{local.halted?"Blocked":"Not blocked by local stop"}</strong>{local.detail?" · "+local.detail:""}</p>}
    <div className="nexus-buttons"><button type="button" className="nexus-stop" disabled={stopInFlight||(control?.state==="on"&&(!local||localBlocked))} onClick={()=>setConfirm("stop")}>Emergency stop</button>{(control?.state==="on"||localBlocked)&&<button type="button" disabled={stopInFlight||!control?.revision||!known} onClick={()=>setConfirm("resume")}>Review resume</button>}</div>
    {confirm&&<div className="nexus-confirm" role="group" aria-label="Confirm emergency action"><strong>{confirm==="stop"?"Stop new protected operations?":"Clear server emergency stop?"}</strong><p className="nexus-muted">{confirm==="stop"?"Engages the existing durable account halt and requests cancellation where supported. It cannot reverse external actions already sent.":"This permits new authorized operations. Cancelled work must be reviewed separately."}</p><div className="nexus-buttons"><button type="button" className={confirm==="stop"?"nexus-stop":""} disabled={stopInFlight} onClick={()=>void apply()}>{pending?"Awaiting acknowledgment…":confirm==="stop"?"Confirm stop":"Confirm resume"}</button><button type="button" disabled={stopInFlight} onClick={()=>setConfirm(null)}>Cancel</button></div></div>}
    {notice&&<p role="status" className="nexus-muted">{notice}</p>}
  </div>;
}


const commandNames:Record<NexusAction,string>={queue_agent:"Queue new task",pause_run:"Pause run",resume_run:"Resume run",cancel_run:"Cancel run",disable_schedule:"Disable schedule",enable_schedule:"Enable schedule",pause_provider_requests:"Pause provider requests",resume_provider_requests:"Resume provider requests",cancel_build_job:"Cancel Build job",stop_browser:"Stop browser",takeover_browser:"Take manual control",handback_browser:"Return managed control",recover_browser:"Recover browser state",revoke_run_approval:"Revoke run approval",review_schedule_skip:"Skip missed work & enable",review_schedule_latest:"Review latest missed occurrence",task_start:"Mark task in progress",task_complete:"Mark task complete",task_reopen:"Reopen task",create_schedule_draft:"Create automation draft",archive_project:"Archive project",restore_project:"Restore project",disable_chat_memory:"Turn off chat memory",exclude_file_retrieval:"Exclude file from retrieval",archive_memory:"Archive memory"};
type SessionReceipt={id:string;action:string;at:string;status:"acknowledged"|"unconfirmed";message:string};
function RecordCommands({record,ownerId,revision,control,local,onReceipt,commandPending,beginCommand,finishCommand,isSessionActive}:{record:NexusRecord;ownerId:string;revision:string|null;control:HaltSnapshot|null;local?:NexusLocalBridge;onReceipt:(r:SessionReceipt)=>void;commandPending:boolean;beginCommand:()=>boolean;finishCommand:()=>void;isSessionActive:()=>boolean}){
 const [review,setReview]=useState<{action:NexusAction;version:string}|null>(null),[goal,setGoal]=useState(""),[scheduleName,setScheduleName]=useState(""),[interval,setInterval]=useState("60"),[pending,setPending]=useState(false),[notice,setNotice]=useState("");
 const mounted=useRef(true);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const version=(action:NexusAction)=>isResourceAction(action)?record.controlVersion??null:revision;
 const blocked=(action:NexusAction)=>!version(action)||pending||commandPending||startsWork(action)&&(control?.state!=="off"||local?.halted===true);
 const goalRequired=review?.action==="queue_agent"||review?.action==="create_schedule_draft";
 const validDraft=review?.action!=="create_schedule_draft"||(scheduleName.trim().length>0&&scheduleName.trim().length<=80&&/^\d+$/.test(interval)&&Number(interval)>=5&&Number(interval)<=10080);
 async function submit(){
  if(!review||blocked(review.action)||review.version!==version(review.action)||goalRequired&&!goal.trim()||!validDraft||!beginCommand())return;
  setPending(true);setNotice("");
  try{
   const action=review.action,id=record.id.slice(record.id.indexOf(":")+1);
   const data={ownerId,action,id,confirmation:"reviewed",...(isResourceAction(action)?{controlVersion:review.version}:{revision:review.version,goal:goalRequired?goal:undefined,...(action==="create_schedule_draft"?{scheduleName,intervalMinutes:Number(interval)}:{})})};
   const result=await nexusCommand({data});
   if(!result.ok){if(mounted.current){setNotice(result.error);setReview(null);}onReceipt({id:record.id,action:commandNames[action],at:new Date().toISOString(),status:"unconfirmed",message:result.error});return;}
   let message=result.message;
   if(!isResourceAction(action)&&local&&isSessionActive()){const sync=await local.refreshWorkspace();message+=" "+sync.message;}
   if(mounted.current){setNotice(message);setGoal("");setScheduleName("");setReview(null);}onReceipt({id:result.recordId,action:commandNames[action],at:new Date().toISOString(),status:"acknowledged",message});notifyNexusChanged();
  }catch{const message="No command acknowledgment received. Refresh and reconcile before retrying.";if(mounted.current){setNotice(message);setReview(null);}onReceipt({id:record.id,action:commandNames[review.action],at:new Date().toISOString(),status:"unconfirmed",message});}
  finally{if(mounted.current)setPending(false);finishCommand();}
 }
 return <div className="nexus-panel" data-testid="nexus-record-controls"><h2><ShieldAlert size={16}/> Operational controls</h2><p className="nexus-muted">Reviewed commands use existing account permissions and native execution policies. New paid calls are not initiated here.</p>
  <div className="nexus-buttons">{record.actions?.map(action=><button type="button" key={action} disabled={blocked(action)} onClick={()=>{const v=version(action);if(v!==null){setReview({action,version:v});setNotice("");}}}>{commandNames[action]}</button>)}</div>
  {review&&<div className="nexus-confirm" data-nexus-review role="group" aria-label="Review command"><strong>{commandNames[review.action]} · {record.name}</strong>{review.action==="create_schedule_draft"&&<div className="nexus-draft-fields"><label className="nexus-muted">Automation name<input aria-label="Automation name" value={scheduleName} maxLength={80} onChange={e=>setScheduleName(e.target.value)}/></label><label className="nexus-muted">Interval in minutes (5–10,080)<input aria-label="Automation interval" type="number" min={5} max={10080} step={1} value={interval} onChange={e=>setInterval(e.target.value)}/></label><p className="nexus-micro">Saved disabled. First enable requires a separate review; execution target can be configured in the native scheduler.</p></div>}{goalRequired&&<label className="nexus-muted">Task instruction<textarea aria-label="Task instruction" value={goal} maxLength={2000} onChange={e=>setGoal(e.target.value)} rows={4}/></label>}
  <p className="nexus-muted">{review.version!==version(review.action)?"The reviewed resource changed. Cancel and review again.":"Confirm the exact action. Existing permissions, budgets and cancellation boundaries stay in effect."}</p>
  <div className="nexus-buttons"><button type="button" disabled={blocked(review.action)||review.version!==version(review.action)||goalRequired&&!goal.trim()||!validDraft} onClick={()=>void submit()}>{pending?"Awaiting acknowledgment…":"Confirm command"}</button><button type="button" disabled={pending} onClick={()=>setReview(null)}>Cancel</button></div></div>}
  {notice&&<p className="nexus-muted" role="status">{notice}</p>}</div>;
}

/** Ticking freshness label: relative age between polls, absolute time on hover.
 * Wakes only when the text can change, so it never churns per-second all day. */
function FreshnessTicker({checkedAt,busy,sourceUnavailable,freshness}:{checkedAt:string|null;busy:boolean;sourceUnavailable:boolean;freshness:"unmeasured"|"recent"|"older"|"stale"}){
 const [now,setNow]=useState(()=>Date.now());
 useEffect(()=>{
  if(!checkedAt)return;
  let timer:ReturnType<typeof setTimeout>|null=null;
  const schedule=()=>{timer=setTimeout(()=>{setNow(Date.now());schedule();},nexusRelativeDelay(checkedAt));};
  schedule();
  return()=>{if(timer)clearTimeout(timer);};
 },[checkedAt]);
 const title=checkedAt&&Number.isFinite(Date.parse(checkedAt))?new Date(checkedAt).toLocaleString():undefined;
 const label=sourceUnavailable?"Sources need review":busy?"Checking sources":checkedAt?"Last check "+nexusRelativeTime(checkedAt,now):"No verified snapshot";
 return <span className="nexus-freshness" data-freshness={sourceUnavailable?"stale":freshness} title={title}>{label}</span>;
}

/** Signed-out orientation: explains what the public map is before the wall of states.
 * Static copy only — no metrics, no invented activity, no implied account data. */
function PublicIntro(){
 return <section className="nexus-panel nexus-public-intro" data-testid="nexus-public-intro" aria-labelledby="nexus-public-intro-title">
  <p className="nexus-kicker">ADRIAN'S MIND OS · PUBLIC VIEW</p>
  <h2 id="nexus-public-intro-title">Welcome to Command Nexus</h2>
  <p className="nexus-muted">The public operations map of Adrian's Mind OS: saved connections, workspace evidence and system status arranged as an explorable spatial scene. Every state comes from a retained record — missing data stays unknown instead of being invented.</p>
  <div className="nexus-capabilities"><span className="nexus-small">What this view contains</span><div><span>Spatial world map</span><span>Evidence-backed states</span><span>Development telemetry</span></div></div>
  <p className="nexus-muted">Sign in to load your private account records, analytics, reviewed commands and emergency controls.</p>
  <div className="nexus-buttons"><a className="nexus-action nexus-primary" href="/login?next=%2Fdashboard">Sign in to unlock operations</a><a className="nexus-action" href="/">Open the native workspace</a></div>
 </section>;
}

/** One directory row, memoized so preview hovers and freshness ticks don't
 * re-render up to a hundred rows. Props are structurally typed: every row
 * source (scene nodes, records, metadata hits) satisfies it. */
type DirectoryRow={id:string;world:string;name:string;state:NexusState;count?:number};
const RecordRow=memo(function RecordRow({row,onSelect}:{row:DirectoryRow;onSelect:(id:string)=>void}){
 const Icon=worldIcon(row.world);
 return <button type="button" className="nexus-record" onClick={()=>onSelect(row.id)} data-testid={"nexus-enter-"+row.id}><span className="nexus-record-icon"><Icon size={19}/></span><span className="nexus-record-copy"><span className="nexus-record-title">{row.name}</span><small><i className="nexus-indicator" style={{background:colors[row.state]}}/>{stateNames[row.state]}{"count" in row&&typeof row.count==="number"?" · "+row.count+" records":""}</small></span><ArrowUpRight size={13} aria-hidden="true" className="nexus-record-arrow"/></button>;
});

function NexusWorkspace({ownerId:verifiedOwnerId,localBridge,sessionEpoch}:{ownerId:string|null;localBridge?:NexusLocalBridge;sessionEpoch?:string|null}){
  const [dataMode,setDataMode]=useState<"live"|"standby">("live");
  const {snapshot,busy,refresh,identityRejected}=useNexusSnapshot(verifiedOwnerId,dataMode==="live");
  const ownerId=identityRejected?null:verifiedOwnerId;
  const activeLive=dataMode==="live";
  const local=ownerId&&localBridge?.ownerId===ownerId?localBridge:undefined;
  const [receipts,setReceipts]=useState<SessionReceipt[]>([]),[commandPending,setCommandPending]=useState(false);
  useEffect(()=>{if(identityRejected)setReceipts([]);},[identityRejected]);
  const sessionActive=useRef(true),flight=useRef(false);
  useEffect(()=>{sessionActive.current=true;return()=>{sessionActive.current=false;};},[]);
  const rememberReceipt=(receipt:SessionReceipt)=>{if(sessionActive.current)setReceipts(old=>[receipt,...old].slice(0,10));};
  const beginCommand=()=>{if(flight.current||!sessionActive.current)return false;flight.current=true;setCommandPending(true);return true;};
  const finishCommand=()=>{flight.current=false;if(sessionActive.current){setCommandPending(false);refresh();}};
  const watchMode=useNexusWatch(ownerId,activeLive);
  const fleet=useDashboardStatus(activeLive);const notion=useWorkspaceGraph(activeLive);
  const publicData=fleet.state.status==="ready"?fleet.state.data:null;
  const [navigation,setNavigation]=useState<string[]>(["nexus"]),[query,setQuery]=useState(""),[graphics,setGraphics]=useState(true);
  const [filter,setFilter]=useState<NexusFilter>("all"),[expanded,setExpanded]=useState(false);
  const [mapMode,setMapMode]=useState<"3d"|"2d">("3d");
  const [listKind,setListKind]=useState<"worlds"|"records">("worlds");
  const [filterOpen,setFilterOpen]=useState(false);
  const filterRef=useRef<HTMLDivElement>(null);
  const [analysis,setAnalysis]=useState(false),[analysisFilter,setAnalysisFilter]=useState<NexusAnalyticsFilter>(DEFAULT_ANALYSIS_FILTER),[analysisDimension,setAnalysisDimension]=useState<DimensionId|null>(null);
  useEffect(()=>{if(!ownerId){setAnalysis(false);setAnalysisFilter(DEFAULT_ANALYSIS_FILTER);setAnalysisDimension(null);}},[ownerId]);
  useEffect(()=>{
    if(!filterOpen)return;
    const outside=(event:PointerEvent)=>{if(!filterRef.current?.contains(event.target as Node))setFilterOpen(false);};
    const escape=(event:KeyboardEvent)=>{if(event.key==="Escape")setFilterOpen(false);};
    document.addEventListener("pointerdown",outside);
    document.addEventListener("keydown",escape);
    return()=>{document.removeEventListener("pointerdown",outside);document.removeEventListener("keydown",escape);};
  },[filterOpen]);

  const [metadata,setMetadata]=useState<{query:string;records:NexusRecord[];matches:number;nextOffset:number|null;revision:string}|null>(null),[metadataBusy,setMetadataBusy]=useState(false),[metadataError,setMetadataError]=useState("");
  const [selectedMetadata,setSelectedMetadata]=useState<{record:NexusRecord;revision:string}|null>(null);
  const searchGeneration=useRef(0);
  const [supportOpen,setSupportOpen]=useState(true),[favorites,setFavorites]=useState<string[]>([]),[viewLoaded,setViewLoaded]=useState(false);
  const [highContrast,setHighContrast]=useState(false),[denseHud,setDenseHud]=useState(false),[causalOpen,setCausalOpen]=useState(false),[splitDeck,setSplitDeck]=useState(false),[timeCutoff,setTimeCutoff]=useState<string|null>(null);
  const storageKey=nexusViewStorageKey(ownerId,sessionEpoch);
  useEffect(()=>{if(storageKey)try{
    // localStorage survives the tab; sessionStorage (legacy) is migrated on read.
    const raw=localStorage.getItem(storageKey)??sessionStorage.getItem(storageKey);
    if(raw){const parsed=JSON.parse(raw) as Record<string,unknown>;const saved=normalizeNexusView(parsed);setNavigation(saved.trail);setGraphics(saved.graphics);setSupportOpen(saved.support);setFavorites(saved.favorites);
      if(isNexusFilter(parsed.filter))setFilter(parsed.filter);
      if(parsed.mode==="split"){setSplitDeck(true);setAnalysis(false);}else if(parsed.mode==="analytics"){setAnalysis(true);setSplitDeck(false);}else if(parsed.mode==="spatial"){setSplitDeck(false);setAnalysis(false);}}
  }catch{/* storage unavailable */}setViewLoaded(true);},[storageKey]);
  useEffect(()=>{if(storageKey&&viewLoaded)try{localStorage.setItem(storageKey,JSON.stringify({trail:navigation,graphics,support:supportOpen,favorites,filter,mode:analysis?"analytics":splitDeck?"split":"spatial"}));}catch{/* storage unavailable */}},[storageKey,viewLoaded,navigation,graphics,supportOpen,favorites,filter,analysis,splitDeck]);
  const toggleFavorite=(id:string)=>setFavorites(old=>old.includes(id)?old.filter(v=>v!==id):[...old,id].slice(-12));
  const safetyRef=useRef<HTMLDivElement>(null);
  const destination=navigation[navigation.length-1]??"nexus";
  const urlStateRestored=useRef(false),urlWriteReady=useRef(false);
  useEffect(()=>{
    const restoreFromUrl=()=>{
      const params=new URLSearchParams(window.location.search);
      const requestedWorld=params.get("nexusWorld");
      if(requestedWorld&&(requestedWorld==="nexus"||isNexusWorld(requestedWorld)))setNavigation(requestedWorld==="nexus"?["nexus"]:["nexus",requestedWorld]);
      const requestedState=params.get("nexusState");
      if(["all","attention","active","observed","saved","unknown"].includes(requestedState??""))setFilter(requestedState as NexusFilter);
      const requestedTelemetry=params.get("nexusTelemetry");
      if(requestedTelemetry==="standby")setDataMode("standby");else setDataMode("live");
      const requestedMap=params.get("nexusMap");
      const requestedList=params.get("nexusList");
      setListKind(requestedList==="records"?"records":"worlds");
      const requestedMode=params.get("nexusMode");
      if(requestedMode==="list"){setGraphics(false);setAnalysis(false);}
      if(requestedMode==="panels"){setGraphics(true);setAnalysis(false);setMapMode("3d");}
      if(requestedMode==="2d"){setGraphics(true);setAnalysis(false);setMapMode("2d");}
      if(requestedMap==="2d")setMapMode("2d");else if(requestedMap==="3d")setMapMode("3d");
      if(requestedMode==="analytics"){setAnalysis(true);setExpanded(false);}
    };
    if(!urlStateRestored.current){restoreFromUrl();urlStateRestored.current=true;}
    window.addEventListener("popstate",restoreFromUrl);
    return()=>window.removeEventListener("popstate",restoreFromUrl);
  },[]);
  useEffect(()=>{
    if(!urlStateRestored.current)return;
    if(!urlWriteReady.current){urlWriteReady.current=true;return;}
    const url=new URL(window.location.href);
    if(destination==="nexus")url.searchParams.delete("nexusWorld");else url.searchParams.set("nexusWorld",destination);
    if(filter==="all")url.searchParams.delete("nexusState");else url.searchParams.set("nexusState",filter);
    url.searchParams.set("nexusMode",analysis?"analytics":!graphics?"list":mapMode==="2d"?"2d":"panels");
    url.searchParams.set("nexusMap",mapMode);
    url.searchParams.set("nexusList",listKind);
    if(dataMode==="standby")url.searchParams.set("nexusTelemetry","standby");else url.searchParams.delete("nexusTelemetry");
    window.history.replaceState(window.history.state,"",url.pathname+url.search+url.hash);
  },[destination,filter,graphics,analysis,mapMode,listKind,dataMode]);
  const searchText=query.trim().slice(0,120);
  const metadataCurrent=ownerId&&metadata?.query===searchText?metadata:null;
  useEffect(()=>{
    const generation=++searchGeneration.current;
    setMetadataError("");
    if(!ownerId||searchText.length<2){setMetadataBusy(false);return;}
    setMetadataBusy(true);
    const timer=setTimeout(()=>void searchNexusMetadata({data:{ownerId,query:searchText,offset:0}}).then(result=>{
      if(searchGeneration.current!==generation)return;
      if(!result.ok||result.ownerId!==ownerId){setMetadata(null);setMetadataError(result.ok?"Account changed during search.":result.error);return;}
      setMetadata({query:searchText,records:result.records,matches:result.matches,nextOffset:result.nextOffset,revision:result.revision});
    }).catch(()=>{if(searchGeneration.current===generation){setMetadata(null);setMetadataError("Saved metadata search unavailable.");}}).finally(()=>{if(searchGeneration.current===generation)setMetadataBusy(false);}),450);
    const genRef=searchGeneration;
    return()=>{clearTimeout(timer);if(genRef.current===generation)genRef.current++;};
  },[ownerId,searchText]);
  const moreMetadata=async()=>{
    if(!ownerId||metadataBusy||metadataCurrent?.nextOffset==null)return;
    const generation=searchGeneration.current,offset=metadataCurrent.nextOffset;setMetadataBusy(true);
    try{const result=await searchNexusMetadata({data:{ownerId,query:searchText,offset}});if(searchGeneration.current!==generation)return;if(!result.ok||result.ownerId!==ownerId){setMetadataError(result.ok?"Account changed during search.":result.error);return;}setMetadata(old=>old&&old.query===searchText?{query:searchText,records:old.revision===result.revision?[...new Map([...old.records,...result.records].map(row=>[row.id,row])).values()].slice(0,200):result.records,matches:result.matches,nextOffset:old.records.length>=150?null:result.nextOffset,revision:result.revision}:old);}catch{if(searchGeneration.current===generation)setMetadataError("More saved metadata could not be loaded.");}finally{if(searchGeneration.current===generation)setMetadataBusy(false);}
  };


  const positions=useRef(new Map<string,NexusCameraPose>());
  const heading=useRef<HTMLHeadingElement>(null);
  const [visited,setVisited]=useState(false);
  const [paperclip,setPaperclip]=useState<Awaited<ReturnType<typeof paperclipStatus>>|null>(null),[paperclipBusy,setPaperclipBusy]=useState(false);
  const paperclipGuard=useRef(true);useEffect(()=>{paperclipGuard.current=true;return()=>{paperclipGuard.current=false;};},[]);
  useEffect(()=>{if(identityRejected){setMetadata(null);setSelectedMetadata(null);setPaperclip(null);setNavigation(["nexus"]);setQuery("");setFavorites([]);}},[identityRejected]);
  const refreshPaperclip=async()=>{if(!ownerId||paperclipBusy)return;setPaperclipBusy(true);try{const result=await paperclipStatus();if(paperclipGuard.current)setPaperclip(result);}catch{if(paperclipGuard.current)setPaperclip({state:"unavailable",message:"Paperclip status was not confirmed.",agents:[],runs:[],checkedAt:new Date().toISOString()});}finally{if(paperclipGuard.current)setPaperclipBusy(false);}};
  const records=useMemo(()=>{
    const rows:NexusRecord[]=[...(snapshot?.supplement??[]),...(snapshot?.inventory?.records??[])];
    if(selectedMetadata?.record.id===destination&&selectedMetadata.revision===snapshot?.workspaceRevision&&!rows.some(row=>row.id===selectedMetadata.record.id))rows.push(selectedMetadata.record);
    for(const c of snapshot?.connections??[]){
      const provider=c.id.startsWith("provider/"),isNotion=c.id.startsWith("notion/"),isMcp=c.id.startsWith("mcp/");
      rows.push({id:"connection:"+c.id,world:provider?"models":isNotion?"knowledge":"connections",name:c.name,source:"owner:connection-registry",configuredProvider:provider?c.id.slice("provider/".length):undefined,state:/attention|error|failed|expired|disabled|missing|unavailable/i.test(c.status)?"attention":"saved",detail:c.status+" · "+c.detail+" · Saved configuration is not runtime proof.",at:null,href:provider?"/?section=connected#owner-api-connect":isMcp?"/?section=tools":"/?section="+c.section+"#connection-"+encodeURIComponent(isNotion?"notion":c.id)});
    }
    for(const c of snapshot?.health?.components??[])rows.push({id:"runtime:"+c.id,world:healthWorld[c.id]??"infrastructure",name:c.label,source:"owner:operational-health",state:runtimeState[c.state]??"unknown",detail:c.detail+" · Basis: "+c.basis,at:c.lastVerifiedAt});
    for(const source of snapshot?.unavailable??[])rows.push({id:"unavailable:"+source,world:source.includes("connection")||source==="Connections"?"connections":"infrastructure",name:source,state:"unavailable",detail:"Source read failed; current state is unknown.",at:null});
    if(publicData){
      rows.push(...publicDevelopmentRecords(publicData));
    }
    if(ownerId&&notion.scope&&notion.graph){
      for(const page of notion.graph.pages)rows.push({id:"notion:"+page.id,world:"knowledge",name:page.title||"Notion page",source:"owner:notion",state:"saved",detail:"Granted Notion "+page.kind+" metadata",at:page.lastEdited,href:"/?section=connected#connection-notion",parent:page.parentId?"notion:"+page.parentId:undefined});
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
  },[snapshot,publicData,ownerId,notion.scope,notion.graph,paperclip,selectedMetadata,destination]);
  const totals=useMemo(()=>{const result={...(snapshot?.inventory?.totals??{})};const initialIds=new Set(snapshot?.inventory?.records.map(r=>r.id)??[]);for(const r of records)if(!initialIds.has(r.id)&&r.id!==selectedMetadata?.record.id)result[r.world]=(result[r.world]??0)+1;return result;},[records,snapshot,selectedMetadata]);
  const relationships=useMemo<NexusRelationship[]>(()=>[
    ...(ownerId&&notion.scope&&notion.graph?notion.graph.edges.map(e=>({source:"notion:"+e.from,target:"notion:"+e.to})):[]),
    ...records.flatMap(r=>[...(r.parent?[{source:r.parent,target:r.id}]:[]),...(r.relatedIds??[]).map(id=>({source:id,target:r.id}))])
  ],[ownerId,notion.scope,notion.graph,records]);
  const loadedSelection=records.some(r=>r.id===destination);
  const exactRequestKey=useRef("");
  useEffect(()=>{
    if(!ownerId||isNexusWorld(destination)||loadedSelection||!snapshot?.workspaceRevision)return;
    const key=JSON.stringify([ownerId,destination,snapshot.workspaceRevision]);
    if(exactRequestKey.current===key)return;
    exactRequestKey.current=key;let active=true;
    void searchNexusMetadata({data:{ownerId,query:"",exactId:destination}}).then(result=>{
      if(!active||!result.ok||result.ownerId!==ownerId)return;
      if(result.records[0]?.id===destination)setSelectedMetadata({record:result.records[0],revision:result.revision});
      else setSelectedMetadata(null);
    }).catch(()=>{});
    return()=>{active=false;if(exactRequestKey.current===key)exactRequestKey.current="";};
  },[ownerId,destination,snapshot?.workspaceRevision,loadedSelection]);
  const missingRecord=useMemo(()=>unavailableSelection(navigation,records),[navigation,records]);
  const missing=Boolean(missingRecord);
  const current=missing?destination:nexusPath(records,destination).at(-1)??"nexus";
  const path=navigation;
  const scene=useMemo(()=>makeNexusScene(missingRecord?[...records,missingRecord]:records,current,totals,relationships),[records,current,totals,relationships,missingRecord]);
  const root=scene.nodes.find(node=>node.id===current)??scene.nodes[0];const isRoot=current==="nexus";
  const scopedFilter=useMemo(()=>({...analysisFilter,state:filter}),[analysisFilter,filter]);
  const filteredRecords=useMemo(()=>{const base=analysisFilter.provider||analysisFilter.project||analysisFilter.agent?records.filter(r=>matchNexusAnalytics(r,{...scopedFilter,state:"all"})):records;if(!timeCutoff)return base;const cut=Date.parse(timeCutoff);if(!Number.isFinite(cut))return base;return base.filter(r=>!r.at||!Number.isFinite(Date.parse(r.at))||Date.parse(r.at)<=cut);},[records,scopedFilter,analysisFilter.provider,analysisFilter.project,analysisFilter.agent,timeCutoff]);
  const visualScene=useMemo(()=>{const visual=nexusFilter(scene,filter);if(filteredRecords===records)return visual;const ids=new Set(filteredRecords.map(r=>r.id)),worlds=new Set(filteredRecords.map(r=>r.world));const nodes=visual.nodes.filter(n=>n.kind==="core"||(n.kind==="world"?worlds.has(n.id):ids.has(n.id))).map(n=>n.kind==="world"?{...n,count:filteredRecords.filter(r=>r.world===n.id).length,state:nexusWorldState(filteredRecords.filter(r=>r.world===n.id))}:n);const visible=new Set(nodes.map(n=>n.id));return {nodes,links:visual.links.filter(l=>visible.has(l.source)&&visible.has(l.target))};},[scene,filter,filteredRecords,records]);
  const analyticInput=useMemo<NexusAnalyticsInput>(()=>({records,relationships,selection:current,filter:scopedFilter,now:Date.now(),checkedAt:snapshot?.checkedAt??null,readable:snapshot?.inventory?.readable===true,unavailable:snapshot?.unavailable??[],partial:snapshot?.partial??[],halt:snapshot?.control?.state??"unknown",totals}),[records,relationships,current,scopedFilter,snapshot,totals]);
  const [previewId,setPreviewId]=useState<string|null>(null);
  const preview=useMemo(()=>{if(!previewId)return null;const direct=scene.nodes.find(n=>n.id===previewId);if(direct)return direct;const record=records.find(n=>n.id===previewId);return record?{...record,kind:"record" as const,color:colors[record.state]}:null;},[previewId,scene,records]);
  const previewRecords=preview?.kind==="world"?records.filter(r=>r.world===preview.id&&!r.id.startsWith("feature:")).slice(0,5):preview?records.filter(r=>r.parent===preview.id||r.relatedIds?.includes(preview.id)).slice(0,5):[];
  const inspectorEvidence=useMemo(()=>{
    const worldId=root.world??(NEXUS_WORLDS.some(world=>world.id===current)?current:null);
    const worldRecords=worldId?records.filter(record=>record.world===worldId&&!record.id.startsWith("feature:")):[];
    const now=Date.now();
    const records24h=worldRecords.filter(record=>{const at=Date.parse(record.at??"");return Number.isFinite(at)&&at<=now&&now-at<=86400000;}).length;
    const sources=[...new Set(worldRecords.map(record=>record.source).filter((source):source is string=>typeof source==="string"&&source.length>0))];
    const latest=worldRecords.reduce((best,record)=>!best||(record.at??"")>(best.at??"")?record:best,null as NexusRecord|null);
    const capabilities=new Set(worldRecords.flatMap(record=>record.capabilities??[]));if(Array.isArray(root.capabilities))root.capabilities.forEach(capability=>capabilities.add(capability));
    return {worldId,ring:nexusRingLabel(worldId),records:worldRecords.length,records24h,sources,latestAt:latest?.at??null,capabilities:capabilities.size};
  },[root,current,records]);
  const previewEvidence=useMemo(()=>{
    if(!preview)return null;
    const worldId=preview.kind==="world"?preview.id:("world" in preview?preview.world:null);
    if(!worldId)return null;
    const worldRecords=records.filter(record=>record.world===worldId&&!record.id.startsWith("feature:"));
    const now=Date.now();
    const records24h=worldRecords.filter(record=>{const at=Date.parse(record.at??"");return Number.isFinite(at)&&at<=now&&now-at<=86400000;}).length;
    const sources=[...new Set(worldRecords.map(record=>record.source).filter((source):source is string=>typeof source==="string"&&source.length>0))];
    const latest=worldRecords.reduce((best,record)=>!best||(record.at??"")>(best.at??"")?record:best,null as NexusRecord|null);
    const capabilities=new Set(worldRecords.flatMap(record=>record.capabilities??[]));if("capabilities" in preview&&Array.isArray(preview.capabilities))preview.capabilities.forEach(capability=>capabilities.add(capability));
    return {worldId,ring:nexusRingLabel(worldId),records:worldRecords.length,records24h,sources,latestAt:latest?.at??null,capabilities:capabilities.size};
  },[preview,records]);
  useEffect(()=>setPreviewId(null),[current]);
  const navigate=useCallback((id:string)=>{const found=metadataCurrent?.records.find(row=>row.id===id);const catalog=found?[...records,found]:records;const p=nexusPath(catalog,id);const next=p[p.length-1];if(found&&metadataCurrent&&!records.some(row=>row.id===id)){setSelectedMetadata({record:found,revision:metadataCurrent.revision});if(metadataCurrent.revision!==snapshot?.workspaceRevision)refresh();}else if(next!==selectedMetadata?.record.id)setSelectedMetadata(null);if(next===current&&!missing)return;setNavigation(prev=>advanceNexusTrail(prev,p));setAnalysisDimension(null);setQuery("");if(!analysis)setFilter("all");setVisited(true);},[metadataCurrent,records,snapshot?.workspaceRevision,selectedMetadata,current,missing,analysis,refresh]);
  const back=useCallback(()=>{setNavigation(prev=>prev.length>1?prev.slice(0,-1):["nexus"]);setAnalysisDimension(null);setQuery("");if(!analysis)setFilter("all");setVisited(true);},[analysis]);
  useEffect(()=>{if(visited)heading.current?.focus({preventScroll:true});},[current,visited]);
  useEffect(()=>{const handler=(event:KeyboardEvent)=>{if(event.key==="Escape"&&filterOpen)return;if(event.key==="Escape"&&navigation.length>1&&!(event.target instanceof HTMLInputElement)&&!(event.target instanceof HTMLTextAreaElement)&&!document.querySelector("[data-nexus-review]")&&!document.querySelector("[data-testid='os-command-palette']"))back();};document.addEventListener("keydown",handler);return()=>document.removeEventListener("keydown",handler);},[navigation.length,filterOpen,back]);
  useEffect(()=>{
   /** "/" focuses the dashboard search — GitHub/Notion/Grafana quick-search pattern.
    * Guarded against dialogs, editable targets and chords so it never steals typing. */
   const handler=(event:KeyboardEvent)=>{
    if(event.key!=="/"||event.metaKey||event.ctrlKey||event.altKey||event.repeat||event.defaultPrevented)return;
    const target=event.target;
    if(target instanceof HTMLInputElement||target instanceof HTMLTextAreaElement||target instanceof HTMLSelectElement||(target instanceof HTMLElement&&target.isContentEditable))return;
    if(document.querySelector("[role=\"dialog\"][aria-modal=\"true\"]")||document.querySelector("[data-testid='os-command-palette']")||document.querySelector("[data-nexus-review]"))return;
    const input=document.querySelector<HTMLInputElement>(".nexus-search");
    if(!input)return;
    event.preventDefault();
    input.focus();
    input.select();
   };
   document.addEventListener("keydown",handler);
   return()=>document.removeEventListener("keydown",handler);
  },[]);
  useEffect(()=>{
    const jump=(worldId:string)=>{if(!isNexusWorld(worldId))return;setNavigation(prev=>advanceNexusTrail(prev,["nexus",worldId]));setAnalysis(false);setQuery("");setVisited(true);};
    try{const queued=sessionStorage.getItem("adrian:nexus-jump-world");if(queued){sessionStorage.removeItem("adrian:nexus-jump-world");jump(queued);}}catch{/* storage unavailable */}
    const onJump=(e:Event)=>{const id=(e as CustomEvent<{worldId?:string}>).detail?.worldId;if(id)jump(id);};
    window.addEventListener(NEXUS_JUMP_EVENT,onJump);
    return()=>window.removeEventListener(NEXUS_JUMP_EVENT,onJump);
  },[]);
  /* Palette-driven view actions: same apply path whether dispatched here or
   * queued by the palette while another route was open. Destructive stops are
   * never executed from the palette — "safety" only reveals the confirm step. */
  useEffect(()=>{
    const apply=(action:NexusViewAction|void)=>{
      if(!action)return;
      if(action==="focus-search"){const input=document.querySelector<HTMLInputElement>(".nexus-search");if(input){input.focus();input.select();}return;}
      if(action==="filter-attention"){setFilter("attention");requestAnimationFrame(()=>{const panel=document.querySelector(".nexus-record-panel");if(panel instanceof HTMLElement)panel.scrollIntoView({block:"center"});});return;}
      if(action==="mode-spatial"){setAnalysis(false);setSplitDeck(false);return;}
      if(action==="mode-split"){setAnalysis(false);setSplitDeck(true);setExpanded(false);return;}
      if(action==="mode-analytics"){setAnalysis(true);setSplitDeck(false);setExpanded(false);return;}
      if(action==="refresh"){refresh();void fleet.refresh();if(ownerId)notion.refresh();return;}
      if(action==="panels"){setExpanded(false);setSupportOpen(v=>!v);return;}
      if(action==="safety"){setExpanded(false);setSupportOpen(true);requestAnimationFrame(()=>{safetyRef.current?.scrollIntoView({block:"center"});safetyRef.current?.querySelector("button")?.focus({preventScroll:true});});return;}
    };
    try{const queued=sessionStorage.getItem("adrian:nexus-view-queued");if(queued){sessionStorage.removeItem("adrian:nexus-view-queued");apply(queued as NexusViewAction);}}catch{/* storage unavailable */}
    const onView=(e:Event)=>apply((e as CustomEvent<{action?:NexusViewAction}>).detail?.action);
    window.addEventListener(NEXUS_VIEW_EVENT,onView);
    return()=>window.removeEventListener(NEXUS_VIEW_EVENT,onView);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- palette actions read live controllers; handlers are stable React setters plus useCallback refresh
  },[refresh,ownerId]);
  useEffect(()=>{
    const sync=()=>{setHighContrast(document.documentElement.dataset.adrianContrast==="high");};
    sync();
    const obs=new MutationObserver(sync);
    obs.observe(document.documentElement,{attributes:true,attributeFilter:["data-adrian-contrast"]});
    return()=>obs.disconnect();
  },[]);
  const filtered=useMemo(()=>{
    const q=query.trim().toLowerCase();
    const source=q?[...new Map([...makeNexusScene(records,"nexus",totals,relationships).nodes.slice(1),...records,...(metadataCurrent?.records??[])].map(row=>[row.id,row])).values()]:isRoot?(listKind==="worlds"?scene.nodes.slice(1):records):NEXUS_WORLDS.some(w=>w.id===current)?records.filter(r=>r.world===current):scene.nodes.slice(1);
    const visibleIds=new Set(filteredRecords.map(r=>r.id)),visibleWorlds=new Set(filteredRecords.map(r=>r.world));
    return source.filter(r=>(q||filteredRecords===records||(NEXUS_WORLDS.some(w=>w.id===r.id)?visibleWorlds.has(r.id):visibleIds.has(r.id)))&&(filter==="all"||(filter==="attention"?(r.state==="attention"||r.state==="unavailable"):r.state===filter))&&(!q||(r.name+" "+r.detail+" "+r.id).toLowerCase().includes(q))).slice(0,q?200:100);
  },[query,records,current,isRoot,scene,totals,relationships,filter,metadataCurrent,filteredRecords,listKind]);
  const metrics=snapshot?.health?.metrics;const readable=snapshot?.inventory?.readable===true;
  const evidence=nexusEvidence(records);
  const queueSummary=nexusQueueSummary(records,current.startsWith("agent:")?current:undefined);
  const coverage=nexusCoverage(records,["agents","automations","connections","models","build","voice","knowledge","browser"],totals);
  const freshness=nexusFreshness(snapshot?.checkedAt);
  const sourceUnavailable=Boolean(snapshot?.unavailable.length);
  const failedUnknown=readable&&metrics?metrics.failed+metrics.unknown:null;
  const trendNow=Date.parse(snapshot?.health?.generatedAt??"");
  const trendEnd=Number.isFinite(trendNow)?trendNow:Date.now();
  const operationHistory=snapshot?.health?.history??[];
  const runHistory=snapshot?.health?.runHistory??[];
  const acknowledgedTrend=bucketOperationalTrend(operationHistory,trendEnd,row=>row.state==="succeeded");
  const failedUnknownTrend=bucketOperationalTrend(operationHistory,trendEnd,row=>row.state==="failed"||row.state==="unknown");
  const verifiedTrend=bucketOperationalTrend(runHistory,trendEnd,row=>row.verified);
  const counts=[
    {name:"Saved connections",value:snapshot&&!snapshot.unavailable.includes("Connections")?String(snapshot.connections.length):"—",detail:"Saved configuration · trend unavailable",trend:null as number[]|null,Icon:Link2,tone:"blue"},
    {name:"Acknowledged operations",value:readable&&metrics?String(metrics.acknowledged):"—",detail:"Retained · 24h",trend:acknowledgedTrend,Icon:ShieldAlert,tone:"violet"},
    {name:"Failed / unknown",value:failedUnknown===null?"—":String(failedUnknown),detail:"Recorded operations · 24h",trend:failedUnknownTrend,Icon:CircleAlert,tone:"amber"},
    {name:"Verified objectives",value:readable&&metrics?String(metrics.verifiedObjectives):"—",detail:"Explicit verification · 24h",trend:verifiedTrend,Icon:Target,tone:"mint"}
  ];
  const selectedRecent=records.filter(r=>r.at&&(isRoot||r.world===root.world)).sort((a,b)=>(b.at??"").localeCompare(a.at??"")).slice(0,6);
  const attention=records.filter(r=>r.state==="attention"||r.state==="unavailable");
  const rootIcon=worldIcon(root.world);
  const RootIcon=rootIcon;
  const updateLabel=!activeLive?"Standby · updates paused":watchMode==="connected"?"Change stream connected":watchMode==="connecting"?"Connecting":"20s refresh";
  /* Stale-while-revalidate: data stays on screen while a check is in flight; the
   * pill only escalates to "Syncing…" once the visible data is genuinely old. */
  const dataAge=snapshot?.checkedAt&&Number.isFinite(Date.parse(snapshot.checkedAt))?Date.now()-Date.parse(snapshot.checkedAt):Number.POSITIVE_INFINITY;
  const revalidating=busy&&dataAge>NEXUS_REFRESH_MS*2&&activeLive;
  const syncLabel=revalidating?"Syncing…":updateLabel;
  const notionCount=ownerId&&notion.scope&&notion.graph?.available?notion.graph.pages.length:null;
  const finance=records.find(r=>r.id==="finance:budget");
  const opsBins=nexusHistoryBins(snapshot?.health?.history??[],snapshot?.health?.generatedAt);
  const renderRecords=()=> <section className="nexus-panel nexus-record-panel" aria-label="World directory"><div className="nexus-panel-head"><h2><Network size={16}/>{query?"Search results":isRoot?(listKind==="worlds"?"Explore worlds":"Records"):"World directory"}</h2><span className="nexus-small">{filtered.length} shown</span></div>{query&&ownerId&&<p className="nexus-muted" role="status">{metadataBusy?"Searching retained metadata…":metadataError|| (metadataCurrent?metadataCurrent.matches+" retained saved-metadata matches · private bodies excluded"+(metadataCurrent.records.length>=200&&metadataCurrent.matches>200?" · Narrow search for further matches.":""):"Search at least two characters for retained metadata.")}</p>}
    {!isRoot&&!query&&<p className="nexus-muted">{(totals[current]??0)>filtered.length?totals[current]+" retained source records · ":""}Up to 48 objects in 3D. Open native controls for complete history.</p>}
    {!graphics?<div className="nexus-telemetry-table-wrap">{isRoot&&!query&&listKind==="worlds"?<table className="nexus-telemetry-table nexus-worlds-table" data-testid="nexus-worlds-table"><thead><tr><th scope="col">World</th><th scope="col">Ring</th><th scope="col">Evidence state</th><th scope="col">Latency</th><th scope="col">Records · 24h</th><th scope="col">Evidence sources</th><th scope="col">Updated</th><th scope="col">Description</th><th scope="col">Open</th></tr></thead><tbody>{filtered.map(row=>{const worldId=row.world;const world=NEXUS_WORLDS.find(item=>item.id===worldId);const worldRecords=records.filter(record=>record.world===worldId&&!record.id.startsWith("feature:"));const now=Date.now();const records24h=worldRecords.filter(record=>{const at=Date.parse(record.at??"");return Number.isFinite(at)&&at<=now&&now-at<=86400000;}).length;const sources=[...new Set(worldRecords.map(record=>record.source).filter((source):source is string=>typeof source==="string"&&source.length>0))];const latest=worldRecords.reduce((best,record)=>!best||(record.at??"")>(best.at??"")?record:best,null as NexusRecord|null);return <tr key={worldId}><th scope="row">{world?.name??row.name}</th><td>{nexusRingLabel(worldId)}</td><td><span className="nexus-table-state" data-state={row.state}><i style={{background:colors[row.state]}}/>{stateNames[row.state]}</span></td><td><span title="No per-world latency measurement is available in the current evidence feed.">Not measured</span></td><td>{records24h}</td><td title={sources.join(", ")||"No source receipts recorded"}>{sources.length}</td><td>{fmt(latest?.at??row.at)}</td><td>{world?.description??row.detail}</td><td><button type="button" onClick={()=>navigate(worldId)} data-testid={"nexus-enter-"+worldId}>Open <ArrowUpRight size={12}/></button></td></tr>})}</tbody></table>:<table className="nexus-telemetry-table" data-testid="nexus-records-table"><thead><tr><th scope="col">Name</th><th scope="col">World</th><th scope="col">Evidence state</th><th scope="col">Last recorded</th><th scope="col">Source detail</th></tr></thead><tbody>{filtered.map(row=>{const record=records.find(item=>item.id===row.id);const worldId=row.world;const worldName=NEXUS_WORLDS.find(item=>item.id===worldId)?.name??worldId;return <tr key={row.id}><th scope="row"><button type="button" onClick={()=>navigate(row.id)} data-testid={"nexus-enter-"+row.id}>{row.name}<ArrowUpRight size={12}/></button></th><td>{worldName}</td><td><span className="nexus-table-state" data-state={row.state}><i style={{background:colors[row.state]}}/>{stateNames[row.state]}</span></td><td>{fmt(record?.at??row.at)}</td><td>{record?.detail??row.detail}</td></tr>})}</tbody></table>}</div>:<div className="nexus-records">{filtered.map(row=><RecordRow key={row.id} row={row} onSelect={navigate}/>)}</div>}
    {query&&metadataCurrent?.nextOffset!=null&&<button type="button" disabled={metadataBusy} onClick={()=>void moreMetadata()}>Load more saved matches</button>}
    {!filtered.length&&<div className="nexus-empty-state"><p className="nexus-muted">{query||filter!=="all"?"No loaded records match.":"No additional records available from current sources. Open the native workspace for unsupported or unmeasured data."}</p>{(query||filter!=="all")&&<div className="nexus-buttons"><span className="nexus-small">Try</span>{["agents","finance","build"].map(term=><button type="button" key={term} onClick={()=>{setQuery(term);setFilter("all");}}>{term}</button>)}</div>}</div>}
  </section>;
  return <section className="nexus-root" data-testid="command-nexus" data-world={current} data-contrast={highContrast?"high":"normal"} data-density={denseHud?"compact":"comfortable"}><div className="nexus-frame">
    <OsShellRail active="dashboard" />
    <header className="nexus-header"><div className="nexus-heading"><div className="nexus-emblem"><RootIcon size={26} strokeWidth={1.8}/></div><div><div className="nexus-kicker">ADRIAN'S MIND OS / COMMAND NEXUS 3.0</div><h1 ref={heading} tabIndex={-1}>{isRoot?"Command Nexus":root.name+" World"}</h1><p className="nexus-muted">{isRoot?"Spatial topology, verified evidence & live scientific safety spine.":root.detail}</p></div></div><div className="nexus-head-status"><NexusIntegrityRing evidence={evidence}/><span className="nexus-status-pill" role="status" data-sync={revalidating?"syncing":watchMode} data-connected={watchMode==="connected"}><span className="nexus-live-dot"/>{syncLabel}</span>{attention.length>0&&<button type="button" className="nexus-status-pill nexus-attention-pill" data-testid="nexus-attention-pill" aria-label={attention.length+" need review — filter the world directory to attention"} onClick={()=>{setFilter("attention");requestAnimationFrame(()=>{const panel=document.querySelector(".nexus-record-panel");if(panel instanceof HTMLElement)panel.scrollIntoView({block:"center"});});}}><CircleAlert size={13} aria-hidden="true"/>{attention.length} need review</button>}<span className="nexus-small">{ownerId?"Private account view":identityRejected?"Account verification required":"Public development view"}</span>{commandPending&&<span className="nexus-status-pill" role="status"><span className="nexus-live-dot"/>Command pending</span>}{ownerId&&<FreshnessTicker checkedAt={snapshot?.checkedAt??null} busy={busy} sourceUnavailable={sourceUnavailable} freshness={freshness}/>}</div></header>
    <div className="nexus-toolbar"><nav className="nexus-crumbs" aria-label="World navigation">{path.length>1&&<button type="button" className="nexus-back" onClick={back} data-testid="nexus-back"><ArrowLeft size={16}/> Back</button>}{path.map((id,i)=><span key={id}>{i>0?<span className="nexus-slash">/</span>:null}{i===path.length-1?<strong>{id==="nexus"?"Nexus":missing?"Record unavailable":root.name}</strong>:<button type="button" onClick={()=>navigate(id)}>{id==="nexus"?"Nexus":NEXUS_WORLDS.find(w=>w.id===id)?.name??records.find(r=>r.id===id)?.name??"Record"}</button>}</span>)}</nav>
      <label className="nexus-search-wrap"><Search size={16}/><input className="nexus-search" aria-label="Search worlds and records" placeholder="Search worlds, agents, tools…" maxLength={120} value={query} onChange={e=>setQuery(e.target.value)}/>{query&&<button type="button" aria-label="Clear search" onClick={()=>setQuery("")}>×</button>}</label>
      <div className="nexus-buttons nexus-toolbar-actions"><div className="nexus-filter" ref={filterRef}>
        <button type="button" className="nexus-filter-trigger" aria-label="Filter by evidence" aria-haspopup="listbox" aria-expanded={filterOpen} aria-controls={filterOpen?"nexus-evidence-filter-options":undefined} onClick={()=>setFilterOpen(open=>!open)}>
          <span>{filter==="all"?"All states":filter==="attention"?"Attention":filter==="active"?"Recorded active":filter==="observed"?"Observed":filter==="saved"?"Saved":"Unverified"}</span><ChevronDown size={14} aria-hidden="true"/>
        </button>
        {filterOpen&&<div id="nexus-evidence-filter-options" className="nexus-filter-options" role="listbox" aria-label="Evidence states">
          {([["all","All states"],["attention","Attention"],["active","Recorded active"],["observed","Observed"],["saved","Saved"],["unknown","Unverified"]] as const).map(([value,label])=><button key={value} type="button" role="option" aria-selected={filter===value} onClick={()=>{setFilter(value);setFilterOpen(false);}}>{label}{filter===value?<span aria-hidden="true">✓</span>:null}</button>)}
        </div>}
      </div>{!graphics&&!analysis&&isRoot&&<div className="nexus-list-content-toggle" role="group" aria-label="List content"><button type="button" aria-pressed={listKind==="worlds"} onClick={()=>setListKind("worlds")}>Worlds</button><button type="button" aria-pressed={listKind==="records"} onClick={()=>setListKind("records")}>Records</button></div>}<button type="button" disabled={!activeLive||busy||fleet.refreshing} title={!activeLive?"Switch to Live to refresh account sources":undefined} onClick={()=>{refresh();void fleet.refresh();if(ownerId)notion.refresh();}}><RefreshCw size={16}/>{!activeLive?"Standby":busy||fleet.refreshing?"Checking…":"Refresh"}</button>{ownerId&&<div className="nxa-mode" role="group" aria-label="Dashboard mode"><button type="button" aria-pressed={!analysis&&!splitDeck} onClick={()=>{setAnalysis(false);setSplitDeck(false);}}><Network size={15}/> Spatial</button><button type="button" aria-pressed={splitDeck} onClick={()=>{setAnalysis(false);setSplitDeck(true);setExpanded(false);}}><Layers3 size={15}/> Split</button><button type="button" aria-pressed={analysis} onClick={()=>{setAnalysis(true);setSplitDeck(false);setExpanded(false);}}><ChartNoAxesCombined size={15}/> Analytics</button></div>}{graphics&&!analysis&&<div className="nxa-mode" role="group" aria-label="Spatial map rendering"><button type="button" aria-label="3D map" aria-pressed={mapMode==="3d"} onClick={()=>{setMapMode("3d");setExpanded(false);}}>3D</button><button type="button" aria-label="2D map" aria-pressed={mapMode==="2d"} onClick={()=>{setMapMode("2d");setExpanded(false);}}>2D</button></div>}<button type="button" aria-label={graphics?"List mode":"3D mode"} title={graphics?"Switch to telemetry table":"Switch to world panels"} aria-pressed={!graphics} onClick={()=>{setAnalysis(false);setSplitDeck(false);setGraphics(v=>!v);}}>{graphics?<List size={16}/>:<Network size={16}/>} {graphics?"List mode":"3D mode"}</button><button type="button" aria-pressed={supportOpen} onClick={()=>{setExpanded(false);setSupportOpen(v=>!v);}}><Layers3 size={16}/> Panels</button>{graphics&&!analysis&&<button type="button" aria-pressed={expanded} onClick={()=>setExpanded(v=>!v)} title={expanded?"Restore panels":"Expand 3D scene"} aria-label={expanded?"Restore panels":"Expand 3D scene"}>{expanded?<Minimize2 size={17}/>:<Maximize2 size={17}/>}</button>}{ownerId&&<button type="button" className="nexus-stop" onClick={()=>{setExpanded(false);setSupportOpen(true);requestAnimationFrame(()=>{safetyRef.current?.scrollIntoView({block:"center"});safetyRef.current?.querySelector("button")?.focus({preventScroll:true});});}}><ShieldAlert size={16}/> Safety</button>}</div>
    </div>
    {favorites.length>0&&<div className="nexus-favorites" aria-label="Pinned worlds">{favorites.map(id=>{const w=NEXUS_WORLDS.find(world=>world.id===id)!;return <button key={id} type="button" onClick={()=>navigate(id)}><span style={{background:w.color}}/>{w.name}</button>})}</div>}
    <NexusPulseRibbon ownerId={ownerId} evidence={evidence} attentionCount={attention.length} watchMode={watchMode} highContrast={highContrast} denseHud={denseHud} onToggleContrast={()=>{const next=!highContrast;setHighContrast(next);document.documentElement.dataset.adrianContrast=next?"high":"normal";}} onToggleDense={()=>setDenseHud(v=>!v)} onOpenCausalDiag={()=>setCausalOpen(v=>!v)} onExportBrief={()=>downloadNexusBriefSvg({world:current,evidence,totalRecords:records.length,attentionCount:attention.length,checkedAt:snapshot?.checkedAt??new Date().toISOString()})}/>
    {causalOpen&&<NexusCausalDrawer onClose={()=>setCausalOpen(false)}/>}
    {identityRejected&&<div className="nexus-panel" role="alert">Private sources were cleared after an account verification mismatch. <button type="button" onClick={refresh}>Recheck account</button></div>}
    {ownerId&&!identityRejected&&snapshot&&!snapshot.health&&!snapshot.inventory&&!busy&&<div className="nexus-panel" role="alert" data-testid="nexus-source-failure"><strong>Account sources unreachable</strong><p className="nexus-muted">The last check returned no health or inventory payload. Nothing has been invented — retry once the sources answer.</p><button type="button" onClick={refresh}>Retry now</button></div>}
    {fleet.state.status==="error"&&<div className="nexus-panel" role="alert" data-testid="nexus-telemetry-failure"><strong>Live telemetry unavailable</strong><p className="nexus-muted">{fleet.state.error} The structural map stays available; no metrics are shown until a check succeeds.</p><button type="button" onClick={()=>void fleet.refresh()}>Retry telemetry</button></div>}
    {fleet.state.status==="ready"&&fleet.state.stale&&<div className="nexus-panel" role="status" data-testid="nexus-telemetry-stale"><strong>Telemetry degraded</strong><p className="nexus-muted">Showing the last good response since {fmt(fleet.state.stale.since)}: {fleet.state.stale.error}</p><button type="button" onClick={()=>void fleet.refresh()}>Retry telemetry</button></div>}
    {missing&&<p role="alert" className="nexus-alert">The selected record is no longer in the loaded sources. Use Back or refresh; its data has not been fabricated.</p>}
    {(analysisFilter.provider||analysisFilter.project||analysisFilter.agent)&&<div className="nxa-filter-notice">Analytical entity filters are linked to the spatial scene. Global search can still find any authorized record. <button type="button" onClick={()=>setAnalysisFilter({...DEFAULT_ANALYSIS_FILTER,state:filter})}>Clear entity filters</button></div>}
    <div className="nexus-kpi-toolbar"><span className="nexus-small">Operational metrics</span><div className="nexus-live-mode" role="group" aria-label="Dashboard telemetry mode"><button type="button" aria-pressed={activeLive} onClick={()=>setDataMode("live")}>Live</button><button type="button" aria-pressed={!activeLive} onClick={()=>setDataMode("standby")}>Standby</button></div></div>
    <div className="nexus-stats" aria-label="Operational metrics">{counts.map(({name,value,detail,trend,Icon,tone})=><div className="nexus-stat" data-tone={tone} key={name}><span className="nexus-stat-icon"><Icon size={19}/></span><div className="nexus-stat-copy"><span className="nexus-small">{name}</span><strong>{value}</strong><span className="nexus-micro">{detail}</span><KpiSparkline values={trend} label={name+" trend across twelve two-hour bins; last 24 hours; retained evidence only"}/></div></div>)}</div>
    <div className="nexus-grid" data-expanded={expanded&&graphics&&!analysis} data-support={supportOpen} data-analysis={analysis} data-split={splitDeck} data-list={!graphics&&!analysis}>
      <div className="nexus-main">
        {!ownerId&&isRoot&&!query&&<PublicIntro/>}
        {query&&renderRecords()}
        {analysis&&ownerId?<NexusAnalyticsPanel input={analyticInput} preferredDimension={analysisDimension} onDimension={setAnalysisDimension} onFilter={f=>{setAnalysisFilter(f);setFilter(f.state as NexusFilter);}} onNavigate={navigate} onSpatial={()=>{setAnalysis(false);setSplitDeck(false);}}/>:splitDeck&&ownerId?<div className="nexus-split-deck">{graphics&&(mapMode==="2d"?<NexusConstellation2D scene={visualScene} records={filteredRecords} world={current} onEnter={navigate} onPreview={setPreviewId}/>:<NexusCanvas scene={visualScene} records={filteredRecords} world={current} onEnter={navigate} onPreview={setPreviewId} viewPositions={positions} focusId={previewId} minimap={<NexusMinimap nodes={scene.nodes} currentWorld={current} onSelect={navigate}/>} inspector={preview&&preview.id!==current?<NexusInspectorDrawer node={preview} neighbors={previewRecords} pinned={favorites.includes(preview.id)} canPin={preview.kind==="world"} onClose={()=>setPreviewId(null)} onEnter={navigate} onTogglePin={toggleFavorite}/>:null}/>)}<div className="nexus-split-analytics"><NexusAnalyticsPanel input={analyticInput} preferredDimension={analysisDimension} onDimension={setAnalysisDimension} onFilter={f=>{setAnalysisFilter(f);setFilter(f.state as NexusFilter);}} onNavigate={navigate} onSpatial={()=>setSplitDeck(false)}/></div></div>:graphics?(mapMode==="2d"?<NexusConstellation2D scene={visualScene} records={filteredRecords} world={current} onEnter={navigate} onPreview={setPreviewId}/>:<NexusCanvas scene={visualScene} records={filteredRecords} world={current} onEnter={navigate} onPreview={setPreviewId} viewPositions={positions} focusId={previewId} minimap={<NexusMinimap nodes={scene.nodes} currentWorld={current} onSelect={navigate}/>} inspector={!analysis&&preview&&preview.id!==current?<NexusInspectorDrawer node={preview} neighbors={previewRecords} pinned={favorites.includes(preview.id)} canPin={preview.kind==="world"} onClose={()=>setPreviewId(null)} onEnter={navigate} onTogglePin={toggleFavorite}/>:null}/>):null}
        {!analysis&&<NexusTimeScrubber records={records} onCutoffChange={setTimeCutoff}/>}
        <NexusScienceStrip records={records}/>
        {!query&&renderRecords()}
        <details className="nexus-panel nexus-source-details"><summary><Database size={15}/> Data freshness & source coverage <ChevronDown size={15}/></summary><div className="nexus-detail-body"><p role="status" className="nexus-muted">{ownerId?(busy?"Checking account sources…":snapshot?"Last attempted check "+fmt(snapshot.checkedAt):"No account snapshot received"):"Public development view · sign in for private operations"} · 20-second backup polling while visible · {watchMode==="connected"?"Database change stream connected":watchMode==="connecting"?"Connecting change stream":"Polling fallback"} · browser write notifications.</p>{publicData&&<p className="nexus-muted">Development snapshot {fmt(publicData.generatedAt)} · {fleet.state.status==="ready"&&fleet.state.stale?"Last good response, stale":"Received response; individual sources may be historical"}</p>}{snapshot?.health?.revision&&<p className="nexus-muted">Production revision {snapshot.health.revision.slice(0,12)}</p>}{snapshot?.unavailable.length?<p className="nexus-muted">Unavailable sources: {snapshot.unavailable.join(", ")}. Missing is not healthy or zero.</p>:null}{snapshot?.partial.length?<p className="nexus-muted">Bounded recent records: {snapshot.partial.join(", ")}. Open native workspaces for full history.</p>:null}<p className="nexus-muted">Records reflect supported sources, not all device state, live trading positions or every provider request. No external provider requests are started by refresh.</p></div></details>
      </div>
      <aside className="nexus-side" aria-label="Operational panels">
        <button type="button" className="nexus-support-toggle" aria-expanded={supportOpen} onClick={()=>setSupportOpen(v=>!v)}><Layers3 size={16}/> Support panels <ChevronDown size={16}/></button>
        <div className="nexus-support-body">
        {!analysis&&preview&&preview.id!==current&&<section className="nexus-panel nexus-peek" aria-label="Node preview"><div className="nexus-panel-head"><h2><Eye size={16}/> {preview.name}</h2><button type="button" className="nexus-icon-button" aria-label="Close node preview" onClick={()=>setPreviewId(null)}>×</button></div><p className="nexus-muted">{preview.detail} · {stateNames[preview.state]}{previewEvidence?" · Last record "+fmt(previewEvidence.latestAt):""}</p>{previewEvidence&&<div className="nexus-inspector-metrics" data-testid="nexus-preview-metrics"><div className="nexus-inspector-metric"><span>Ring</span><strong>{previewEvidence.ring}</strong></div><div className="nexus-inspector-metric"><span>Records</span><strong>{previewEvidence.records}</strong></div><div className="nexus-inspector-metric"><span>Records · 24h</span><strong>{previewEvidence.records24h}</strong></div><div className="nexus-inspector-metric"><span>Evidence sources</span><strong title={previewEvidence.sources.join(", ")||"No source receipts recorded"}>{previewEvidence.sources.length}</strong></div><div className="nexus-inspector-metric"><span>Known capabilities</span><strong>{previewEvidence.capabilities}</strong></div><div className="nexus-inspector-metric"><span>Latency</span><strong title="No per-world latency measurement is available in the current evidence feed.">Not measured</strong></div></div>}<div className="nexus-peek-links">{previewRecords.map(row=><button key={row.id} type="button" onClick={()=>navigate(row.id)}>{row.name}<ArrowUpRight size={12}/></button>)}</div><div className="nexus-buttons"><button type="button" className="nexus-primary" onClick={()=>navigate(preview.id)}>Enter world <ArrowUpRight size={14}/></button>{preview.kind==="world"&&<button type="button" aria-pressed={favorites.includes(preview.id)} onClick={()=>toggleFavorite(preview.id)}>{favorites.includes(preview.id)?"Unpin world":"Pin world"} <Pin size={14} className="shrink-0"/></button>}</div></section>}
        {ownerId&&!analysis&&<NexusAnalyticsSummary input={analyticInput} onOpen={dimension=>{setAnalysisDimension(dimension);setAnalysis(true);setExpanded(false);}}/>}
        {ownerId&&<NexusPersistenceControls ownerId={ownerId} onOpenSafety={()=>{setSupportOpen(true);requestAnimationFrame(()=>{safetyRef.current?.scrollIntoView({block:"center"});safetyRef.current?.querySelector("button")?.focus({preventScroll:true});});}}/>}
        {ownerId&&<DashboardDesktopControlPanel ownerId={ownerId} onOpenSafety={()=>{setSupportOpen(true);requestAnimationFrame(()=>{safetyRef.current?.scrollIntoView({block:"center"});safetyRef.current?.querySelector("button")?.focus({preventScroll:true});});}}/>}
        
        {!isRoot&&<section className="nexus-panel"><div className="nexus-panel-head"><h2><RootIcon size={17}/> World information</h2>{isNexusWorld(current)&&<button type="button" aria-pressed={favorites.includes(current)} onClick={()=>toggleFavorite(current)} className="nexus-icon-button">{favorites.includes(current)?"Unpin":"Pin"} <Pin size={14} className="shrink-0"/></button>}</div><p className="nexus-muted">{root.detail}</p><p className="nexus-muted">{stateNames[root.state]} · Last record time {fmt(inspectorEvidence.latestAt)}</p><div className="nexus-inspector-metrics" data-testid="nexus-world-inspector-metrics"><div className="nexus-inspector-metric"><span>Ring</span><strong>{inspectorEvidence.ring}</strong></div><div className="nexus-inspector-metric"><span>Records</span><strong>{inspectorEvidence.records}</strong></div><div className="nexus-inspector-metric"><span>Records · 24h</span><strong>{inspectorEvidence.records24h}</strong></div><div className="nexus-inspector-metric"><span>Evidence sources</span><strong title={inspectorEvidence.sources.join(", ")||"No source receipts recorded"}>{inspectorEvidence.sources.length}</strong></div><div className="nexus-inspector-metric"><span>Known capabilities</span><strong>{inspectorEvidence.capabilities}</strong></div><div className="nexus-inspector-metric"><span>Latency</span><strong title="No per-world latency measurement is available in the current evidence feed.">Not measured</strong></div></div>{root.capabilities?.length?<div className="nexus-capabilities"><span className="nexus-small">Saved tool permissions · not active calls</span><div>{root.capabilities.map(cap=><span key={cap}>{cap}</span>)}</div></div>:null}{root.facts?.length?<dl className="nexus-facts">{root.facts.map(f=><div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>:null}{root.href&&ownerId&&<a href={root.href} className="nexus-action nexus-primary">Open native controls <ArrowUpRight size={15}/></a>}{ownerId&&!analysis&&<button type="button" className="nexus-action" onClick={()=>setAnalysis(true)}><ChartNoAxesCombined size={15}/> Inspect dimensions</button>}</section>}
        {!ownerId&&<section className="nexus-panel nexus-signin"><h2><ShieldAlert size={17}/> Private operations</h2><p className="nexus-muted">Sign in to load account records and enable controls.</p><a className="nexus-action nexus-primary" href="/login?next=%2Fdashboard">Sign in to unlock operations</a></section>}
        {ownerId&&(isRoot||root.world==="agents"||root.world==="automations")&&<section className="nexus-panel nexus-queue-panel" aria-label="Queue and schedule evidence"><div className="nexus-panel-head"><h2><Workflow size={16}/> Queue & schedules</h2><span className="nexus-small">Saved records</span></div><div className="nexus-queue-counts">{Object.entries(queueSummary.categories).filter(([key])=>key!=="terminal").map(([key,value])=><div key={key}><span>{key}</span><strong>{snapshot?.inventory?.readable?value:"—"}</strong></div>)}</div><div className="nexus-list">{queueSummary.runs.map(run=><button key={run.id} type="button" onClick={()=>navigate(run.id)}><i className="nexus-indicator" style={{background:colors[run.state]}}/><span>{run.name}</span><ArrowUpRight size={13}/></button>)}</div><p className="nexus-small">{queueSummary.schedules.enabled} enabled · {queueSummary.schedules.disabled} disabled · {queueSummary.schedules.review} require review (loaded)</p>{queueSummary.schedules.upcoming.map(job=><button key={job.id} className="nexus-due-row" type="button" onClick={()=>navigate(job.id)}><span>{job.name}</span><small>Recorded due {fmt(job.schedule?.dueAt)} · {job.schedule?.environment}</small></button>)}<p className="nexus-micro">Due dates are not execution receipts. Open a record to review available commands.</p></section>}
        {root.progress&&<section className="nexus-panel"><div className="nexus-panel-head"><h2><Activity size={16}/> Workflow progress</h2><span className="nexus-small">{root.progress.recorded}/{root.progress.total} receipts</span></div><div className="nexus-progress-track" role="progressbar" aria-label="Recorded step receipts" aria-valuenow={root.progress.recorded} aria-valuemin={0} aria-valuemax={root.progress.total}><i style={{width:root.progress.recorded/Math.max(1,root.progress.total)*100+"%"}}/></div><p className="nexus-micro">Recorded cursor {root.progress.position} of {root.progress.total}. Receipt presence is not objective verification.</p><div className="nexus-step-list">{root.progress.steps.map((step,i)=><div key={i} data-state={step.state}><i/>{step.label}<small>{step.state==="recorded"?"Receipt":step.state==="current"?"Current":"No receipt"}</small></div>)}</div></section>}
        {ownerId&&!missing&&root.actions!==undefined?<RecordCommands key={root.id} record={root} ownerId={ownerId} revision={snapshot?.workspaceRevision??null} control={snapshot?.control??null} local={local} onReceipt={rememberReceipt} commandPending={commandPending} beginCommand={beginCommand} finishCommand={finishCommand} isSessionActive={()=>sessionActive.current}/>:null}
        {ownerId&&<div ref={safetyRef}><EmergencyControl ownerId={ownerId} control={snapshot?.control??null} onRefresh={refresh} local={local}/></div>}
        {ownerId&&receipts.length>0&&<section className="nexus-panel" aria-label="Session command receipts"><div className="nexus-panel-head"><h2><Activity size={16}/> Command receipts</h2><span className="nexus-small">This session</span></div><div className="nexus-list">{receipts.map((receipt,i)=><div key={receipt.at+i} className="nexus-event"><strong className="nexus-small">{receipt.action} · {receipt.status}</strong><p className="nexus-muted">{receipt.message}</p><span className="nexus-micro">{fmt(receipt.at)}</span>{records.some(r=>r.id===receipt.id)&&<button type="button" onClick={()=>navigate(receipt.id)}>Open acknowledged record <ArrowUpRight size={12}/></button>}</div>)}</div></section>}
        
        
        {ownerId&&root.world==="agents"&&<div className="nexus-panel"><h2><Bot size={17}/> Paperclip runtime</h2><p className="nexus-muted">{paperclip?paperclip.message+" · "+fmt(paperclip.checkedAt):"On-demand check of the explicitly authorised Paperclip company. No inference or task is started."}</p><button type="button" disabled={paperclipBusy} onClick={()=>void refreshPaperclip()}>{paperclipBusy?"Checking…":"Check Paperclip"}</button></div>}
        <section className="nexus-panel"><div className="nexus-panel-head"><h2><CircleAlert size={17}/> Attention</h2><span className="nexus-small">{attention.length}</span></div><div className="nexus-list">{attention.slice(0,5).map(row=><button type="button" key={row.id} onClick={()=>navigate(row.id)}><i className="nexus-indicator" style={{background:colors[row.state]}}/><span>{row.name}</span><ArrowUpRight size={13}/></button>)}{!attention.length&&<p className="nexus-muted">No alerts in loaded records. Unmeasured services may still need attention.</p>}</div></section>
        <section className="nexus-panel nexus-coverage"><div className="nexus-panel-head"><h2><Eye size={17}/> Operational visibility</h2><span className="nexus-small">Loaded evidence</span></div>{coverage.map(row=>{const w=NEXUS_WORLDS.find(x=>x.id===row.world)!;return <button className="nexus-coverage-row" key={row.world} type="button" onClick={()=>navigate(row.world)}><span>{w.name}</span><span className="nexus-coverage-meter" aria-hidden="true">{([[row.observed,"#58dcb1"],[row.active,"#62cfff"],[row.attention,"#efaa73"],[row.saved,"#8e95e8"],[row.unknown,"#67718d"]] as const).map(([n,c])=>n>0?<i key={c} style={{width:n/Math.max(1,row.known)*100+"%",background:c}}/>:null)}</span><small>{row.known?row.loaded+"/"+row.known:"—"}</small></button>})}<p className="nexus-micro">Loaded / retained metadata, not a health or uptime ratio.</p></section>
        <section className="nexus-panel"><div className="nexus-panel-head"><h2><Activity size={17}/> Operations · 24h</h2><span className="nexus-small">{opsBins.total} receipts</span></div>{opsBins.total>0?<div className="nexus-chart" role="img" aria-label={opsBins.total+" retained operations in eight three-hour bins"+(opsBins.bins.some(b=>b.failed>0)?"; includes failed receipts":"")}>{opsBins.bins.map((bin,i)=>{const tone=bin.failed>0?"bad":bin.unknown>0?"warn":bin.acknowledged>0?"ok":"empty";const detail=bin.total?bin.total+" receipts · "+bin.acknowledged+" acknowledged · "+bin.failed+" failed · "+bin.unknown+" unknown":"No timestamped receipts in this window";return <div key={i} className="nexus-chart-bin" title={detail}><i data-tone={tone} style={{height:Math.max(2,bin.total/Math.max(1,opsBins.max)*100)+"%"}}/></div>;})}</div>:<div className="nexus-no-chart">No timestamped operations to chart.</div>}<p className="nexus-micro">Retained connected-operation evidence only.</p></section>
        <section className="nexus-panel"><div className="nexus-panel-head"><h2><Workflow size={17}/> Recent evidence</h2></div><div className="nexus-list">{selectedRecent.map(row=><div className="nexus-event" key={row.id}><button type="button" onClick={()=>navigate(row.id)}><i className="nexus-indicator" style={{background:colors[row.state]}}/><span>{row.name}</span></button><span className="nexus-micro">{fmt(row.at)} · {stateNames[row.state]}</span></div>)}{!selectedRecent.length&&<p className="nexus-muted">No timestamped evidence in this view.</p>}</div></section>
        <details className="nexus-panel nexus-source-details"><summary><Eye size={16}/> Evidence legend <ChevronDown size={15}/></summary><div className="nexus-legend">{Object.entries(stateNames).map(([s,name])=><span key={s}><i className="nexus-indicator" style={{background:colors[s as NexusState]}}/>{name}</span>)}</div></details>
        </div>
      </aside>
    </div>
    {query&&renderRecords()}
<NexusOperationsPanels history={snapshot?.health?.history??[]} generatedAt={snapshot?.health?.generatedAt} coverage={coverage} onNavigate={navigate}/>
    <NexusBottomTelemetry attention={attention.length} totalRecords={records.length} knowledge={notionCount===null?"—":String(notionCount)} usage={finance?.detail??"Spend not measured"} checkedAt={fmt(snapshot?.checkedAt)} freshness={{snapshot:snapshot?.checkedAt?fmt(snapshot.checkedAt):busy?"Checking…":"Not verified",knowledge:notion.graph?.available?fmt(notion.graph.generatedAt):notion.checking?"Checking…":"Unavailable",updates:!activeLive?"Standby":watchMode==="connected"?"Connected":watchMode==="connecting"?"Connecting":"Polling"}} onNavigate={navigate} onReviewAttention={()=>{navigate("nexus");setFilter("attention");setQuery("");setAnalysis(false);setGraphics(false);setListKind("records");setExpanded(false);}} onRefreshKnowledge={()=>notion.refresh()}/>
    {!query&&renderRecords()}
    <details className="nexus-panel nexus-source-details"><summary><Database size={15}/> Data freshness & source coverage <ChevronDown size={15}/></summary><div className="nexus-detail-body"><p role="status" className="nexus-muted">{ownerId?(busy?"Checking account sources…":snapshot?"Last attempted check "+fmt(snapshot.checkedAt):"No account snapshot received"):"Public development view · sign in for private operations"} · {activeLive?"20-second backup polling while visible":"Automatic updates paused in Standby"} · {watchMode==="connected"?"Database change stream connected":watchMode==="connecting"?"Connecting change stream":"Polling fallback"} · browser write notifications.</p>{publicData&&<p className="nexus-muted">Development snapshot {fmt(publicData.generatedAt)} · {fleet.state.status==="ready"&&fleet.state.stale?"Last good response, stale":"Received response; individual sources may be historical"}</p>}{snapshot?.health?.revision&&<p className="nexus-muted">Production revision {snapshot.health.revision.slice(0,12)}</p>}{snapshot?.unavailable.length?<p className="nexus-muted">Unavailable sources: {snapshot.unavailable.join(", ")}. Missing is not healthy or zero.</p>:null}{snapshot?.partial.length?<p className="nexus-muted">Bounded recent records: {snapshot.partial.join(", ")}. Open native workspaces for full history.</p>:null}<p className="nexus-muted">Records reflect supported sources, not all device state, live trading positions or every provider request. No external provider requests are started by refresh.</p></div></details>
  </div></section>;
}
const WORLD_ICONS:Record<string,LucideIcon>={nexus:BrainCircuit,agents:Bot,models:BrainCircuit,connections:Link2,knowledge:FolderOpen,chat:MessageSquare,memory:Database,automations:CalendarClock,build:Code2,voice:Mic,browser:Globe,intelligence:Layers3,trading:ChartNoAxesCombined,media:ImageIcon,social:Send,finance:Wallet,infrastructure:Server,activity:Activity,controls:ShieldAlert};
function worldIcon(world:string){return WORLD_ICONS[world]??Box;}

export function CommandNexus({localBridge}:{localBridge?:NexusLocalBridge}={}){
  const {user,isPending,error,retry}=useCurrentUserState();
  if(isPending)return <p className="p-6 text-sm" role="status">Checking account session…</p>;
  if(error)return <div className="p-6" role="alert">Account verification failed. <button type="button" onClick={retry}>Retry session</button></div>;
  const owner=user&&!user.isDevFallback?user.id:null;
  return <NexusWorkspace key={JSON.stringify([owner,user?.sessionEpoch])} ownerId={owner} sessionEpoch={user?.sessionEpoch} localBridge={localBridge}/>;
}
