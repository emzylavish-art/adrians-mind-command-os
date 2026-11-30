import { useEffect,useMemo,useRef,useState,type MutableRefObject } from "react";
import type { NexusNode,NexusScene } from "@/lib/mind/dashboard/nexus-data";
import { nexusPage,nexusPositions,nexusCameraDistance,nexusLinkPulse,NEXUS_STATE_COLORS,type NexusVector } from "@/lib/mind/dashboard/nexus-visual-model";
import { ChevronLeft,ChevronRight,Minus,Plus,RotateCcw,Move3D } from "lucide-react";

type Vector=NexusVector;
type Positioned=NexusNode&Vector&{fx:number;fy:number;fz:number};
type GraphLink={source:string|Positioned;target:string|Positioned;kind:"contains"|"relationship"};
type Camera=import("three").PerspectiveCamera;
type GraphApi={
 backgroundColor:(c:string)=>GraphApi;showNavInfo:(v:boolean)=>GraphApi;nodeId:(id:string)=>GraphApi;
 nodeLabel:(fn:(n:Positioned)=>string)=>GraphApi;nodeVal:(fn:(n:Positioned)=>number)=>GraphApi;
 nodeColor:(fn:(n:Positioned)=>string)=>GraphApi;nodeThreeObject:(fn:(n:Positioned)=>import("three").Object3D)=>GraphApi;
 linkColor:(fn:(l:GraphLink)=>string)=>GraphApi;linkWidth:(fn:(l:GraphLink)=>number)=>GraphApi;linkOpacity:(n:number)=>GraphApi;
 linkDirectionalParticles:(fn:(l:GraphLink)=>number)=>GraphApi;linkDirectionalParticleWidth:(n:number)=>GraphApi;linkDirectionalParticleSpeed:(n:number)=>GraphApi;
 cooldownTicks:(ticks:number)=>GraphApi;onNodeClick:(fn:(n:Positioned)=>void)=>GraphApi;onNodeHover:(fn:(n:Positioned|null)=>void)=>GraphApi;
 graphData:(g:{nodes:Positioned[];links:GraphLink[]})=>GraphApi;
 cameraPosition:{():Vector;(p:Vector,target:Vector,ms:number):GraphApi};
 width:(n:number)=>GraphApi;height:(n:number)=>GraphApi;scene:()=>import("three").Scene;
 camera:()=>Camera;renderer:()=>import("three").WebGLRenderer;
 controls:()=>{enabled:boolean;enableDamping:boolean;minDistance:number;maxDistance:number;enablePan:boolean};
 graph2ScreenCoords:(x:number,y:number,z:number)=>{x:number;y:number};
 pauseAnimation:()=>GraphApi;resumeAnimation:()=>GraphApi;_destructor:()=>void;
};
const escapeLabel=(v:string)=>v.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]??c));
const endpoint=(v:string|Positioned)=>typeof v==="string"?v:v.id;
const stateLabels={observed:"Observed",active:"Recorded active",attention:"Review",unavailable:"Unavailable",unknown:"Unverified",saved:"Saved"};
type View={scene:NexusScene;key:string;world:string};
type Point={node:Positioned;radius:number};
const origin={x:0,y:0,z:0};
export function NexusCanvas({scene,onEnter,world,viewPositions}:{scene:NexusScene;onEnter:(id:string)=>void;world:string;viewPositions:MutableRefObject<Map<string,Vector>>}){
 const host=useRef<HTMLDivElement>(null),api=useRef<GraphApi|null>(null),enter=useRef(onEnter),orbitRef=useRef(true);
 const [size,setSize]=useState({width:typeof window!=="undefined"&&window.innerWidth<700?390:700,height:430}),[page,setPage]=useState(0),[status,setStatus]=useState<"loading"|"ready"|"unavailable">("loading"),[retry,setRetry]=useState(0),[hover,setHover]=useState(""),[orbit,setOrbit]=useState(true);
 const worldSeen=useRef(world);const effectivePage=worldSeen.current===world?page:0;
 const pageData=useMemo(()=>nexusPage(scene,world==="nexus",size.width,effectivePage),[scene,world,size.width,effectivePage]);
 const key=world+"#"+pageData.index+"#"+(size.width<570?"compact":"wide");
 const view=useMemo<View>(()=>({scene:pageData.scene,key,world}),[pageData.scene,key,world]);
 const latest=useRef(view);latest.current=view;enter.current=onEnter;orbitRef.current=orbit;
 const labels=useRef(new Map<string,HTMLElement>());
 const layoutCache=useRef(new Map<string,{ids:string;positions:Map<string,Vector>}>());
 const paintRef=useRef<((v:View)=>void)|null>(null),resetRef=useRef<(()=>void)|null>(null),entryRef=useRef<((id:string)=>void)|null>(null);
 useEffect(()=>{if(worldSeen.current!==world){worldSeen.current=world;setPage(0);setHover("");}},[world]);
 useEffect(()=>{if(page>=pageData.pages)setPage(pageData.pages-1);},[page,pageData.pages]);
 useEffect(()=>{if(api.current){api.current.controls().enabled=orbit;}},[orbit]);
 useEffect(()=>{
  const element=host.current;if(!element)return;const mount:HTMLDivElement=element;
  let disposed=false,failed=false,instance:GraphApi|null=null,observer:ResizeObserver|null=null,frame=0,enterTimer:ReturnType<typeof setTimeout>|null=null,previousKey="",preSavedKey="";
  let environment:{group:import("three").Group;dispose:()=>void}|null=null;
  let environmentKey="",art:ReturnType<typeof import("./nexus-scene-art").createNexusArt>|null=null;
  const objects=new Map<string,{signature:string;mesh:import("three").Group;radius:number;dispose:()=>void}>();
  let points=new Map<string,Point>();
  let nodeMap=new Map<string,Positioned>();
  let activeWorld="";
  const motion=window.matchMedia("(prefers-reduced-motion: reduce)");
  const reduced=()=>motion.matches||document.documentElement.dataset.adrianMotion==="reduce";
  const forgetTimer=()=>{if(enterTimer)clearTimeout(enterTimer);enterTimer=null;};
  const clean=()=>{
   observer?.disconnect();observer=null;forgetTimer();cancelAnimationFrame(frame);frame=0;
   if(environment){instance?.scene().remove(environment.group);environment.dispose();environment=null;}
   if(instance){try{instance._destructor();}catch{/* context lost */}}instance=null;api.current=null;paintRef.current=null;resetRef.current=null;entryRef.current=null;
   for(const obj of objects.values())obj.dispose();objects.clear();art?.dispose();art=null;points.clear();nodeMap.clear();mount.replaceChildren();
  };
  const lost=(event:Event)=>{event.preventDefault();if(disposed||failed)return;failed=true;clean();setStatus("unavailable");};
  const paintLabels=()=>{
   if(disposed||failed||!instance||document.hidden)return;
   const camera=instance.camera(),width=mount.clientWidth,height=mount.clientHeight;
   const cameraPosition=camera.position;
   for(const [id,el] of labels.current){
    const p=points.get(id);if(!p){el.style.visibility="hidden";continue;}
    const pos=instance.graph2ScreenCoords(p.node.x,p.node.y,p.node.z);
    const distance=Math.hypot(cameraPosition.x-p.node.x,cameraPosition.y-p.node.y,cameraPosition.z-p.node.z)||1;
    const rad=p.radius*height/(2*Math.tan((camera.fov||50)*Math.PI/360)*distance);
    const visible=Number.isFinite(pos.x)&&Number.isFinite(pos.y)&&pos.x>=-15&&pos.x<=width+15&&pos.y>=-25&&pos.y<=height+15;
    el.style.visibility=visible?"visible":"hidden";
    if(!visible)continue;
    el.style.left=Math.max(29,Math.min(width-29,pos.x)).toFixed(1)+"px";el.style.top=Math.max(4,Math.min(height-20,pos.y+rad*.76)).toFixed(1)+"px";
    el.style.zIndex=String(p.node.kind==="core"?5:Math.max(1,Math.min(4,Math.floor(1100/distance))));
   }
   frame=requestAnimationFrame(paintLabels);
  };
  const visibility=()=>{
   if(!instance)return;
   if(document.hidden){instance.pauseAnimation();cancelAnimationFrame(frame);frame=0;}
   else{instance.resumeAnimation();if(!frame)frame=requestAnimationFrame(paintLabels);}
  };
  mount.addEventListener("webglcontextlost",lost,true);document.addEventListener("visibilitychange",visibility);
  setStatus("loading");
  void Promise.all([import("3d-force-graph"),import("three"),import("./nexus-scene-art")]).then(([module,T,visual])=>{
   if(disposed||failed)return;
   art=visual.createNexusArt();
   const g=new module.default(mount,{controlType:"orbit"}) as unknown as GraphApi;
   instance=g;api.current=g;g.backgroundColor("#050716");
   g.scene().background=art.background;g.scene().backgroundIntensity=1;
   g.renderer().setPixelRatio(Math.min(window.devicePixelRatio||1,mount.clientWidth<570?1.25:1.7));
   const ctl=g.controls();ctl.enabled=orbitRef.current;ctl.enableDamping=!reduced();ctl.minDistance=80;ctl.maxDistance=1300;ctl.enablePan=false;
   const newObject=(n:Positioned)=>{
    const signature=JSON.stringify([n.name,n.color,n.kind,n.world,n.state,activeWorld==="nexus"]);
    const old=objects.get(n.id);if(old?.signature===signature)return old.mesh;
    old?.dispose();const value=art!.node(n,activeWorld==="nexus");objects.set(n.id,{signature,...value});return value.mesh;
   };
   const resolved=(id:string|Positioned)=>nodeMap.get(endpoint(id));
   const relationshipPulse=(l:GraphLink)=>!reduced()&&nexusLinkPulse(l.kind,resolved(l.source),resolved(l.target))?2:0;
   g.showNavInfo(false).nodeId("id").nodeLabel(n=>escapeLabel(n.name+" · "+stateLabels[n.state])).nodeVal(n=>n.kind==="core"?12:n.kind==="world"?4:2)
    .nodeColor(n=>n.color).nodeThreeObject(newObject).linkColor(l=>l.kind==="relationship"?"#b9adff":resolved(l.target)?.color??"#7885e3").linkWidth(l=>l.kind==="relationship"?.65:.48).linkOpacity(.78)
    .linkDirectionalParticles(relationshipPulse).linkDirectionalParticleWidth(1.5).linkDirectionalParticleSpeed(.004).cooldownTicks(0)
    .onNodeHover(n=>{mount.style.cursor=n?"pointer":orbitRef.current?"grab":"default";setHover(n?n.name+" · "+stateLabels[n.state]:"");})
    .onNodeClick(n=>{if(n.kind!=="core")entryRef.current?.(n.id);});
   function getFit(v:View){
    const coords=new Map([...points].map(([id,p])=>[id,{x:p.node.x,y:p.node.y,z:p.node.z}]));
    return nexusCameraDistance(v.scene.nodes,coords,mount.clientWidth,mount.clientHeight,g.camera().fov||50);
   }
   function fit(v:View,ms=0){g.cameraPosition({x:0,y:0,z:getFit(v)},origin,ms);}
   resetRef.current=()=>{forgetTimer();fit(latest.current,reduced()?0:220);};
   entryRef.current=(id)=>{
    if(disposed||failed||enterTimer)return;const p=points.get(id);if(!p||p.node.kind==="core")return;
    const current=latest.current;viewPositions.current.set(current.key,g.cameraPosition());preSavedKey=current.key;
    if(reduced()){enter.current(id);return;}
    const c=g.cameraPosition(),factor=.78;
    g.cameraPosition({x:c.x*factor+p.node.x*(1-factor),y:c.y*factor+p.node.y*(1-factor),z:c.z*factor+p.node.z*(1-factor)}, {x:p.node.x*.35,y:p.node.y*.35,z:p.node.z*.35},180);
    enterTimer=setTimeout(()=>{enterTimer=null;if(!disposed&&latest.current.key===current.key)enter.current(id);},190);
   };
   const paint=(v:View)=>{
    if(disposed||failed||!art)return;
    const changed=previousKey!==v.key;if(changed){forgetTimer();if(previousKey&&preSavedKey!==previousKey)viewPositions.current.set(previousKey,g.cameraPosition());preSavedKey="";}
    activeWorld=v.world;
    const ids=new Set(v.scene.nodes.map(n=>n.id)),identity=v.scene.nodes.map(n=>n.id).join("|");
    let cached=layoutCache.current.get(v.key);
    if(!cached||cached.ids!==identity){cached={ids:identity,positions:nexusPositions(v.scene.nodes,v.world==="nexus")};layoutCache.current.set(v.key,cached);if(layoutCache.current.size>48){const oldest=layoutCache.current.keys().next().value;if(oldest&&oldest!==v.key)layoutCache.current.delete(oldest);}}
    const nodes=v.scene.nodes.map(n=>{const p=cached!.positions.get(n.id)??origin;return {...n,...p,fx:p.x,fy:p.y,fz:p.z};});
    nodeMap=new Map(nodes.map(n=>[n.id,n]));
    points=new Map(nodes.map(n=>[n.id,{node:n,radius:n.kind==="core"?29:n.kind==="world"?13.2:10.3}]));
    const newEnvironmentKey=v.key+"#"+nodes.length;
    if(environmentKey!==newEnvironmentKey){if(environment){g.scene().remove(environment.group);environment.dispose();}environment=art.environment(v.world,v.scene.nodes[0],Math.max(75,...nodes.map(n=>Math.hypot(n.x,n.y))));g.scene().add(environment.group);environmentKey=newEnvironmentKey;}
    g.graphData({nodes,links:v.scene.links.map(l=>({...l}))});
    // Apply link evidence after graphData; containment lines never imply real traffic.
    g.linkDirectionalParticles(relationshipPulse);
    for(const [id,obj] of objects)if(!ids.has(id)){obj.dispose();objects.delete(id);}
    if(changed){const saved=viewPositions.current.get(v.key);if(saved)g.cameraPosition(saved,origin,reduced()||!previousKey?0:400);else fit(v,reduced()||!previousKey?0:400);previousKey=v.key;}
   };
   paintRef.current=paint;
   const resize=()=>{
    if(disposed||failed)return;const width=Math.max(1,mount.clientWidth),height=Math.max(1,mount.clientHeight);g.width(width).height(height);
    setSize(prev=>prev.width===width&&prev.height===height?prev:{width,height});
   };
   resize();paint(latest.current);observer=new ResizeObserver(resize);observer.observe(mount);
   visibility();setStatus("ready");
   const motionChange=()=>{if(disposed||!instance)return;g.controls().enableDamping=!reduced();g.linkDirectionalParticles(relationshipPulse);};
   motion.addEventListener?.("change",motionChange);
   const originalClean=()=>motion.removeEventListener?.("change",motionChange);
   mount.addEventListener("nexus-dispose",originalClean,{once:true});
  }).catch(()=>{if(!disposed){failed=true;clean();setStatus("unavailable");}});
  return()=>{disposed=true;if(instance&&previousKey)viewPositions.current.set(previousKey,instance.cameraPosition());mount.dispatchEvent(new Event("nexus-dispose"));mount.removeEventListener("webglcontextlost",lost,true);document.removeEventListener("visibilitychange",visibility);clean();};
 },[retry,viewPositions]);
 useEffect(()=>{paintRef.current?.(view);},[view]);
 const zoom=(factor:number)=>{const g=api.current;if(!g)return;const p=g.cameraPosition(),length=Math.hypot(p.x,p.y,p.z)||1,f=Math.max(85,Math.min(1300,length*factor))/length;g.cameraPosition({x:p.x*f,y:p.y*f,z:p.z*f},origin,window.matchMedia("(prefers-reduced-motion: reduce)").matches?0:180);};
 const movePage=(delta:number)=>setPage(p=>Math.max(0,Math.min(pageData.pages-1,p+delta)));
 return <div className="nexus-scene" data-nexus-state={status}>
   <div className="nexus-scene-top"><span className="nexus-scene-title"><span className="nexus-live-dot"/>{world==="nexus"?"SYSTEM TOPOLOGY":"OPERATIONAL WORLD"}</span><span>{pageData.total? pageData.scene.nodes.length-1+" / "+pageData.total+" visible":"No child records loaded"}</span><span className="nexus-scene-hint">Orbit · pinch / scroll · tap</span></div>
   <div className="nexus-stage">
    <div ref={host} className={"nexus-canvas "+(!orbit?"nexus-orbit-off":"")} role="region" aria-label="360 degree interactive Command Nexus" data-testid="nexus-canvas"/>
    {status==="ready"&&<div className="nexus-spatial-labels" aria-label="Spatial navigation">{pageData.scene.nodes.map(n=>n.kind==="core"?<span key={n.id} ref={el=>{if(el)labels.current.set(n.id,el);else labels.current.delete(n.id);}} className="nexus-node-label nexus-core-label"><strong>{n.name}</strong><small>{world==="nexus"?"Command core":stateLabels[n.state]}</small></span>:<button key={n.id} ref={el=>{if(el)labels.current.set(n.id,el);else labels.current.delete(n.id);}} type="button" className="nexus-node-label" data-testid={"nexus-spatial-node-"+n.id} data-nexus-state={n.state} title={n.name+" · "+stateLabels[n.state]} aria-label={"Enter "+n.name} onClick={()=>entryRef.current?.(n.id)}><strong>{n.name}</strong><small><i style={{background:NEXUS_STATE_COLORS[n.state]}}/>{n.count!==undefined?n.count+" records":stateLabels[n.state]}</small></button>)}</div>}
    {status!=="ready"&&<div className="nexus-scene-message" role="status">{status==="loading"?"Opening 3D space…":"3D graphics unavailable. All worlds and controls remain accessible below."}{status==="unavailable"&&<button type="button" onClick={()=>setRetry(n=>n+1)}>Retry 3D</button>}</div>}
   </div>
   {pageData.pages>1&&<div className="nexus-sector-nav" aria-label="Scene pages"><button type="button" aria-label="Previous scene page" disabled={pageData.index===0} onClick={()=>movePage(-1)}><ChevronLeft size={16}/></button><span><strong>{pageData.label}</strong><small>{pageData.index+1} of {pageData.pages} · all worlds in directory</small></span><button type="button" aria-label="Next scene page" disabled={pageData.index+1>=pageData.pages} onClick={()=>movePage(1)}><ChevronRight size={16}/></button></div>}
   <div className="nexus-scene-footer"><span aria-live="polite">{hover||"Select a world or record"}</span><div className="nexus-buttons"><button type="button" aria-label="Zoom in" disabled={status!=="ready"} onClick={()=>zoom(.82)}><Plus size={16}/></button><button type="button" aria-label="Zoom out" disabled={status!=="ready"} onClick={()=>zoom(1.22)}><Minus size={16}/></button><button type="button" aria-label="Reset camera" disabled={status!=="ready"} onClick={()=>resetRef.current?.()}><RotateCcw size={15}/> Fit</button><button type="button" aria-pressed={orbit} onClick={()=>setOrbit(v=>!v)}><Move3D size={15}/>{orbit?"Orbit on":"Orbit off"}</button></div></div>
 </div>;
}
