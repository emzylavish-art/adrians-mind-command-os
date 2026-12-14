import {useMemo,useState} from "react";
import {ChartScatter,Layers3} from "lucide-react";
import {NEXUS_WORLDS,type NexusRecord} from "@/lib/mind/dashboard/nexus-data";
import {NEXUS_METRICS,nexusMetricMatrix,nexusProjection,type NexusAnalyticsInput,type MetricDefinition,type MetricObservation} from "@/lib/mind/dashboard/nexus-analytics";
const palette=["#baa5ff","#72d5e8","#e1bc75","#77d8ae"];
const numeric=(m:MetricDefinition)=>["count","ms","percent","tokens","USD"].includes(m.unit);
const label=(records:readonly NexusRecord[],id:string)=>id==="nexus"?"All worlds":NEXUS_WORLDS.find(w=>w.id===id)?.name??records.find(r=>r.id===id)?.name??"Unavailable record";
function raw(m:MetricDefinition,v:MetricObservation|undefined){
 if(v?.value==null)return "—";
 if(typeof v.value==="string")return m.unit==="timestamp"?new Date(v.value).toLocaleString():v.value;
 const number=new Intl.NumberFormat(undefined,{maximumFractionDigits:m.unit==="USD"?6:m.unit==="percent"?2:0}).format(v.value);
 return m.unit==="USD"?"$"+number:m.unit==="percent"?number+"%":m.unit==="count"?number:number+" "+m.unit;
}
const presets=["execution.queued","reliability.failed","performance.p50","economics.input","economics.output","connectivity.edges"];
export function NexusMetricMatrixPanel({input,onNavigate}:{input:NexusAnalyticsInput;onNavigate:(id:string)=>void}){
 const [open,setOpen]=useState(false);
 return <details className="nxa-card nxa-matrix-shell" onToggle={e=>setOpen(e.currentTarget.open)}><summary><Layers3 size={17}/> Cross-dimensional comparison <span>Raw units · optional projection</span></summary>{open&&<Matrix input={input} onNavigate={onNavigate}/>}</details>;
}
function Matrix({input,onNavigate}:{input:NexusAnalyticsInput;onNavigate:(id:string)=>void}){
 const [selection,setSelection]=useState<string[]>(["agents","finance"]),[metricIds,setMetricIds]=useState<string[]>(presets),[xId,setXId]=useState("economics.input"),[yId,setYId]=useState("economics.output");
 const matrix=useMemo(()=>nexusMetricMatrix(input,selection,metricIds),[input,selection,metricIds]);
 const axes=matrix.definitions.filter(numeric);
 const projection=useMemo(()=>nexusProjection(matrix,xId,yId),[matrix,xId,yId]);
 const maxX=Math.max(1,...projection.points.map(p=>p.x)),maxY=Math.max(1,...projection.points.map(p=>p.y));
 const possible=[...NEXUS_WORLDS.map(w=>({id:w.id,name:w.name})),...input.records.filter(r=>!r.id.startsWith("feature:")&&!r.id.startsWith("lane:")&&!r.id.startsWith("commit:")).slice(0,100).map(r=>({id:r.id,name:r.name}))].filter(r=>r.id!==input.selection);
 const setScope=(index:number,id:string)=>setSelection(old=>old.map((v,i)=>i===index?id:v));
 return <div data-testid="nexus-cross-matrix" className="nxa-matrix">
  <p className="nxa-muted">Compare several authorized entities or worlds across analytical domains using the same time window and filters. No composite intelligence score or invented normalized values.</p>
  <div className="nxa-matrix-scopes">{[0,1].map(i=><label key={i}>Comparison {i+1}<select aria-label={"Matrix comparison "+(i+1)} value={selection[i]} onChange={e=>setScope(i,e.target.value)}><option value="">None</option>{possible.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>)}</div>
  <label className="nxa-matrix-add">Add metric<select aria-label="Add cross-domain metric" value="" onChange={e=>{if(e.target.value&&!metricIds.includes(e.target.value)&&metricIds.length<12)setMetricIds(old=>[...old,e.target.value]);}}><option value="">Choose a measurement</option>{NEXUS_METRICS.filter(m=>!metricIds.includes(m.id)).map(m=><option key={m.id} value={m.id}>{m.dimension} · {m.label}</option>)}</select></label>
  <div className="nxa-matrix-chips">{matrix.definitions.map(m=><button type="button" key={m.id} aria-label={"Remove "+m.label} disabled={metricIds.length<=1} onClick={()=>setMetricIds(old=>old.filter(id=>id!==m.id))}>{m.dimension} · {m.label} ×</button>)}</div>
  <div className="nxa-matrix-scroll" tabIndex={0} role="region" aria-label="Cross-dimensional values"><table><thead><tr><th>Metric / unit</th>{matrix.columns.map((c,i)=><th key={c.selection}><button type="button" onClick={()=>onNavigate(c.selection)}><i style={{background:palette[i]}}/>{label(input.records,c.selection)}</button></th>)}</tr></thead><tbody>{matrix.definitions.map(m=><tr key={m.id}><th scope="row"><span>{m.dimension}</span> {m.label}<small>{m.unit} · {m.window}</small></th>{matrix.columns.map(c=>{const v=c.values.find(o=>o.id===m.id);return <td key={c.selection}><strong>{raw(m,v)}</strong><small>{v?.status.replaceAll("_"," ")??"unmeasured"}</small></td>})}</tr>)}</tbody></table></div>
  <div className="nxa-card-head"><h3><ChartScatter size={17}/> Two-feature projection</h3><span className="nxa-pill">Raw axes</span></div>
  <div className="nxa-matrix-scopes"><label>X axis<select aria-label="Projection X metric" value={axes.some(m=>m.id===xId)?xId:""} onChange={e=>setXId(e.target.value)}><option value="">Choose X</option>{axes.map(m=><option key={m.id} value={m.id}>{m.label} ({m.unit})</option>)}</select></label><label>Y axis<select aria-label="Projection Y metric" value={axes.some(m=>m.id===yId)?yId:""} onChange={e=>setYId(e.target.value)}><option value="">Choose Y</option>{axes.map(m=><option key={m.id} value={m.id}>{m.label} ({m.unit})</option>)}</select></label></div>
  {projection.points.length>=2?<><svg className="nxa-projection" viewBox="0 0 320 170" role="img" aria-label="Two-feature scatter plot of measured values"><defs><pattern id="nxa-grid" width="34" height="26" patternUnits="userSpaceOnUse"><path d="M 34 0 H0 V26" fill="none" stroke="#424667" strokeWidth=".7"/></pattern></defs><rect x="30" y="12" width="275" height="130" rx="4" fill="url(#nxa-grid)" stroke="#5c6086"/><path d="M30 12V142H305" fill="none" stroke="#929ab8" strokeWidth="1"/><g fill="#aeb7d2" fontSize="8"><text x="25" y="16" textAnchor="end">{maxY.toLocaleString(undefined,{maximumFractionDigits:2})}</text><text x="25" y="145" textAnchor="end">0</text><text x="30" y="154">0</text><text x="305" y="154" textAnchor="end">{maxX.toLocaleString(undefined,{maximumFractionDigits:2})}</text></g>{projection.points.map(p=>{const i=matrix.columns.findIndex(c=>c.selection===p.selection);return <circle key={p.selection} cx={30+p.x/maxX*275} cy={142-p.y/maxY*130} r={5} fill={palette[i]} fillOpacity={p.partial?.65:1} stroke="#f2f3ff" strokeWidth="1"><title>{label(input.records,p.selection)}: {p.x}, {p.y}{p.partial?" (partial)":""}</title></circle>})}</svg><div className="nxa-legend">{projection.points.map(p=><span key={p.selection}><i style={{background:palette[matrix.columns.findIndex(c=>c.selection===p.selection)]}}/>{label(input.records,p.selection)}{p.partial?" · partial":""}</span>)}</div></>:<div className="nxa-empty">Choose two different numeric metrics with at least two measured scopes. Missing observations are not plotted.</div>}
  <p className="nxa-muted">{projection.omitted} scope(s) omitted for missing or incompatible measurements. Each axis uses its own raw unit. Points may overlap; exact values remain in the table. This is an exploratory comparison, not dimensionality reduction or proof of causation.</p>
 </div>;
}
