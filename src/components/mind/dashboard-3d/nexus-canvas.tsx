import { useEffect,useMemo,useRef,useState,type MutableRefObject,type PointerEvent as ReactPointerEvent } from "react";
import { NEXUS_WORLDS,makeNexusScene,type NexusNode,type NexusRecord,type NexusScene } from "@/lib/mind/dashboard/nexus-data";
import { nexusPage,nexusOverviewBranches,nexusPositions,nexusCameraDistance,nexusRoomCameraDistance,nexusRoomCamera,nexusLinkPulse,nexusNodeRadius,placeNexusLabels,nexusZoomPose,nexusAutomaticOrbit,NEXUS_STATE_COLORS,type NexusVector,type NexusCameraPose,type NexusLabelTarget } from "@/lib/mind/dashboard/nexus-visual-model";
import { ChevronLeft,ChevronRight,Minus,Plus,RotateCcw,Move3D,GitBranch,Hand,RotateCw } from "lucide-react";
import type * as Three from "three";
import type { OrbitControls as Orbit } from "three/examples/jsm/controls/OrbitControls.js";
type Vector=NexusVector;
type View={scene:NexusScene;key:string;world:string};
type SceneNode={node:NexusNode;mesh:Three.Group;radius:number;signature:string;dispose:()=>void};
type MotionLink={curve:Three.QuadraticBezierCurve3;particles:Three.Mesh[];source:NexusNode;target:NexusNode};
type Art=ReturnType<typeof import("./nexus-scene-art").createNexusArt>;
const stateLabels={observed:"Observed",active:"Recorded active",attention:"Review",unavailable:"Unavailable",unknown:"Unverified",saved:"Saved"};
const origin={x:0,y:0,z:0};
function NexusFallbackCanvas({scene,onEnter}:{scene:NexusScene;onEnter:(id:string)=>void}){
 const canvas=useRef<HTMLCanvasElement>(null);
 const [focusRing,setFocusRing]=useState<0|1|2|3>(0),[zoom,setZoom]=useState(1),[offset,setOffset]=useState({x:0,y:0}),[hovered,setHovered]=useState<{id:string;x:number;y:number}|null>(null),[expanded,setExpanded]=useState(false),[ready,setReady]=useState(false);
 const drag=useRef<{x:number;y:number;ox:number;oy:number}|null>(null);
 const points=useRef<Array<{id:string;x:number;y:number;r:number}>>([]);
 useEffect(()=>{
  const element=canvas.current;if(!element)return;
  const context=element.getContext("2d");if(!context)return;
  let frame=0,observer:ResizeObserver|null=null,started=0;
  const motion=window.matchMedia("(prefers-reduced-motion: reduce)");let reduced=motion.matches;
  const draw=(now:number)=>{
   frame=0;const rect=element.getBoundingClientRect(),dpr=Math.min(window.devicePixelRatio||1,2),w=Math.max(1,rect.width),h=Math.max(1,rect.height);
   if(element.width!==Math.round(w*dpr)||element.height!==Math.round(h*dpr)){element.width=Math.round(w*dpr);element.height=Math.round(h*dpr);}
   context.setTransform(dpr,0,0,dpr,0,0);context.clearRect(0,0,w,h);
   const cx=w/2+offset.x,cy=h/2+offset.y,base=Math.min(w*.39,h*.39)*zoom;
   context.strokeStyle="rgba(148,163,184,.17)";context.lineWidth=1;
   for(let ring=1;ring<=3;ring++){context.beginPath();context.arc(cx,cy,base*ring/3,0,Math.PI*2);context.stroke();}
   context.fillStyle="rgba(34,211,238,.045)";context.beginPath();context.arc(cx,cy,base*.12,0,Math.PI*2);context.fill();
   const rows=NEXUS_WORLDS.map((world,index)=>({world,index,node:scene.nodes.find(n=>n.id===world.id)}));
   const rings=[4,6,8],locations:Array<{id:string;x:number;y:number;r:number}>=[];
   let cursor=0;
   for(let ring=1;ring<=3;ring++){
    const count=rings[ring-1],radius=base*ring/3;
    for(let j=0;j<count;j++){
     const entry=rows[cursor++];if(!entry)continue;
     const angle=-Math.PI/2+j*Math.PI*2/count+(ring===2?Math.PI/6:ring===3?Math.PI/8:0);
     const x=cx+Math.cos(angle)*radius,y=cy+Math.sin(angle)*radius;
     if(focusRing&&focusRing!==ring)continue;
     const color=entry.node?.color??entry.world.color,pulse=reduced?0:Math.sin((now-started)/650+entry.index)*1.7;
     context.strokeStyle=color+"88";context.lineWidth=1.2;context.beginPath();context.moveTo(cx,cy);context.lineTo(x,y);context.stroke();
     context.fillStyle=color;context.shadowColor=color;context.shadowBlur=12;
     context.beginPath();context.arc(x,y,6+pulse,0,Math.PI*2);context.fill();context.shadowBlur=0;
     context.fillStyle="#e5e7eb";context.font="11px system-ui";context.textAlign="center";
     context.fillText(entry.world.name.length>17?entry.world.name.slice(0,16)+"…":entry.world.name,x,y+20);
     locations.push({id:entry.world.id,x,y,r:18});
    }
   }
   context.fillStyle="#c4b5fd";context.shadowColor="#8b5cf6";context.shadowBlur=18;context.beginPath();context.arc(cx,cy,10,0,Math.PI*2);context.fill();context.shadowBlur=0;
   context.fillStyle="#f8fafc";context.font="600 11px system-ui";context.textAlign="center";context.fillText("ADRIAN’S MIND",cx,cy+28);
   points.current=locations;
   if(!reduced)frame=requestAnimationFrame(draw);
  };
  started=performance.now();draw(started);setReady(points.current.length===NEXUS_WORLDS.length);
  const motionChange=()=>{reduced=motion.matches;if(reduced&&frame){cancelAnimationFrame(frame);frame=0;}else if(!reduced&&!frame)frame=requestAnimationFrame(draw);};motion.addEventListener?.("change",motionChange);
  observer=new ResizeObserver(()=>{if(frame)cancelAnimationFrame(frame);draw(performance.now());});observer.observe(element);
  return()=>{cancelAnimationFrame(frame);motion.removeEventListener?.("change",motionChange);observer?.disconnect();};
 },[scene,focusRing,zoom,offset]);
 const pointerDown=(event:ReactPointerEvent<HTMLCanvasElement>)=>{setHovered(null);drag.current={x:event.clientX,y:event.clientY,ox:offset.x,oy:offset.y};event.currentTarget.setPointerCapture(event.pointerId);};
 const pointerUp=(event:ReactPointerEvent<HTMLCanvasElement>)=>{const start=drag.current;drag.current=null;if(!start||Math.hypot(event.clientX-start.x,event.clientY-start.y)>6)return;const rect=event.currentTarget.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;const hit=points.current.find(p=>Math.hypot(p.x-x,p.y-y)<=p.r);if(hit)onEnter(hit.id);};
 const pointerMove=(event:ReactPointerEvent<HTMLCanvasElement>)=>{const start=drag.current;if(start){setOffset({x:start.ox+event.clientX-start.x,y:start.oy+event.clientY-start.y});setHovered(null);return;}const rect=event.currentTarget.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top,hit=points.current.find(p=>Math.hypot(p.x-x,p.y-y)<=p.r);setHovered(hit?{id:hit.id,x,y}:null);};
 return <section className={"nexus-2d-fallback"+(expanded?" nexus-2d-expanded":"")} aria-label="2D Neural Constellation fallback">
  <div className="nexus-fallback-toolbar"><strong>Neural Constellation · 2D fallback</strong><button type="button" onClick={()=>setExpanded(v=>!v)}>{expanded?"Collapse":"Expand"}</button><div role="group" aria-label="Ring focus">{(["All","Inner","Middle","Outer"] as const).map((label,index)=><button type="button" key={label} aria-pressed={focusRing===index} onClick={()=>setFocusRing(index as 0|1|2|3)}>{label}</button>)}</div><div><button type="button" aria-label="Zoom out" onClick={()=>setZoom(v=>Math.max(.65,v-.15))}>−</button><button type="button" aria-label="Zoom in" onClick={()=>setZoom(v=>Math.min(1.8,v+.15))}>+</button><button type="button" onClick={()=>{setZoom(1);setOffset({x:0,y:0});setFocusRing(0);}}>Reset</button></div></div>
  <div className="nexus-2d-canvas-wrap"><canvas ref={canvas} data-map-ready={ready} className="nexus-2d-canvas" role="img" aria-label="Interactive three-ring map of all 18 Adrian's Mind OS worlds. Drag to pan, hover for a world label, use zoom controls, or select a world from the list below." onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerLeave={()=>setHovered(null)} onPointerCancel={()=>{drag.current=null;setHovered(null);}}/>{hovered&&<div className="nexus-2d-hover-pill" style={{left:hovered.x,top:hovered.y}}>{NEXUS_WORLDS.find(world=>world.id===hovered.id)?.name??hovered.id}</div>}</div>
  <div className="nexus-fallback-worlds">{NEXUS_WORLDS.map(world=>{const node=scene.nodes.find(n=>n.id===world.id);return <button type="button" key={world.id} onClick={()=>onEnter(world.id)}><i style={{background:node?.color??world.color}}/><span>{world.name}</span><small>{node?.count??"—"}</small></button>;})}</div>
 </section>;
}

export function NexusCanvas({scene,records=[],onEnter,onPreview,world,viewPositions}:{scene:NexusScene;records?:readonly NexusRecord[];onEnter:(id:string)=>void;onPreview?:(id:string|null)=>void;world:string;viewPositions:MutableRefObject<Map<string,NexusCameraPose>>}){
 const host=useRef<HTMLDivElement>(null),enter=useRef(onEnter),preview=useRef(onPreview),orbitRef=useRef(true),panRef=useRef(false),autoRef=useRef(false);
 const [size,setSize]=useState({width:700,height:430}),[page,setPage]=useState(0),[status,setStatus]=useState<"loading"|"ready"|"unavailable">("loading"),[retry,setRetry]=useState(0),[hover,setHover]=useState(""),[orbit,setOrbit]=useState(true),[branches,setBranches]=useState(true),[pan,setPan]=useState(false),[autoRotate,setAutoRotate]=useState(false),[motionReduced,setMotionReduced]=useState(false),[map2dOpen,setMap2dOpen]=useState(false);
 useEffect(()=>{const open2d=()=>setMap2dOpen(true);window.addEventListener("nexus:open-2d-map",open2d);return()=>window.removeEventListener("nexus:open-2d-map",open2d);},[]);
 const worldSeen=useRef(world);const effectivePage=worldSeen.current===world?page:0;
 const pageData=useMemo(()=>nexusPage(scene,world==="nexus",size.width,effectivePage),[scene,world,size.width,effectivePage]);
 const shownScene=useMemo(()=>nexusOverviewBranches(pageData.scene,records,size.width,branches&&world==="nexus"),[pageData.scene,records,size.width,branches,world]);
 const key=world+"#"+pageData.index+"#"+(size.width<570?"compact":size.width<1150?"medium":"wide")+"#"+(branches&&size.width>=880?"branches":"plain");
 const view=useMemo<View>(()=>({scene:shownScene,key,world}),[shownScene,key,world]);
 const latest=useRef(view);latest.current=view;enter.current=onEnter;preview.current=onPreview;orbitRef.current=orbit;panRef.current=pan;autoRef.current=autoRotate;
 const labels=useRef(new Map<string,HTMLElement>());
 const layoutCache=useRef(new Map<string,{ids:string;positions:Map<string,Vector>}>());
 const controller=useRef<{paint:(v:View)=>void;reset:()=>void;zoom:(factor:number)=>void;enter:(id:string)=>void;setOrbit:(enabled:boolean,pan:boolean)=>void}|null>(null);
 useEffect(()=>{if(worldSeen.current!==world){worldSeen.current=world;setPage(0);setHover("");}},[world]);
 useEffect(()=>{if(page>=pageData.pages)setPage(pageData.pages-1);},[page,pageData.pages]);
 useEffect(()=>{controller.current?.setOrbit(orbit,pan);},[orbit,pan]);
 useEffect(()=>{const media=window.matchMedia("(prefers-reduced-motion: reduce)");const update=()=>{const value=media.matches||document.documentElement.dataset.adrianMotion==="reduce";setMotionReduced(value);if(value)setAutoRotate(false);};update();media.addEventListener?.("change",update);const observer=new MutationObserver(update);observer.observe(document.documentElement,{attributes:true,attributeFilter:["data-adrian-motion"]});return()=>{observer.disconnect();media.removeEventListener?.("change",update);};},[]);
 useEffect(()=>{
  const element=host.current;if(!element)return;const mount:HTMLDivElement=element;
  let disposed=false,failed=false,renderer:Three.WebGLRenderer|null=null,controls:Orbit|null=null,scene3:Three.Scene|null=null,camera:Three.PerspectiveCamera|null=null;
  let observer:ResizeObserver|null=null,frame=0,enterTimer:ReturnType<typeof setTimeout>|null=null,previousKey="",preSavedKey="",dirty=true,lastDraw=0;
  let art:Art|null=null,environment:{group:Three.Group;dispose:()=>void}|null=null,environmentKey="";
  const nodes=new Map<string,SceneNode>();let edges:Three.Group|null=null,motions:MotionLink[]=[];
  let edgeSignature="",hoverId="",tween:{from:Three.Vector3;to:Three.Vector3;fromTarget:Three.Vector3;toTarget:Three.Vector3;start:number;duration:number}|null=null,interacting=false,lastFrame=0;
  let removeListeners:(()=>void)|null=null;
  const media=window.matchMedia("(prefers-reduced-motion: reduce)");
  const reduced=()=>media.matches||document.documentElement.dataset.adrianMotion==="reduce";
  const clearEnter=()=>{if(enterTimer)clearTimeout(enterTimer);enterTimer=null;};
  const saveCamera=(k:string)=>{if(camera&&controls&&k){const p=camera.position,t=controls.target;viewPositions.current.set(k,{position:{x:p.x,y:p.y,z:p.z},target:{x:t.x,y:t.y,z:t.z}});}};
  const cleanEdges=()=>{if(edges){scene3?.remove(edges);edges.traverse(o=>{const m=o as Three.Mesh;if(m.isMesh){m.geometry.dispose();(Array.isArray(m.material)?m.material:[m.material]).forEach(mat=>mat.dispose());}});edges=null;}motions=[];edgeSignature="";};
  const cleanup=()=>{
   observer?.disconnect();observer=null;clearEnter();cancelAnimationFrame(frame);frame=0;removeListeners?.();removeListeners=null;
   cleanEdges();for(const item of nodes.values()){scene3?.remove(item.mesh);item.dispose();}nodes.clear();
   if(environment){scene3?.remove(environment.group);environment.dispose();environment=null;}controls?.dispose();controls=null;art?.dispose();art=null;
   try{renderer?.dispose();}catch{/* context lost */}renderer=null;scene3=null;camera=null;controller.current=null;mount.replaceChildren();
  };
  const lost=(event:Event)=>{event.preventDefault();if(disposed||failed)return;failed=true;cleanup();setStatus("unavailable");};
  setStatus("loading");
  void Promise.all([import("three"),import("three/examples/jsm/controls/OrbitControls.js"),import("./nexus-scene-art")]).then(([T,{OrbitControls},visual])=>{
   if(disposed||failed)return;
   art=visual.createNexusArt();const worldScene=new T.Scene();scene3=worldScene;worldScene.background=art.background;
   const perspective=new T.PerspectiveCamera(48,1,.2,3500);camera=perspective;
   const gl=new T.WebGLRenderer({antialias:true,alpha:false,powerPreference:"low-power"});renderer=gl;
   gl.setClearColor(0x050716,1);gl.outputColorSpace=T.SRGBColorSpace;gl.toneMapping=T.ACESFilmicToneMapping;gl.toneMappingExposure=1.35;
   gl.domElement.setAttribute("aria-hidden","true");gl.domElement.style.display="block";gl.domElement.style.width="100%";gl.domElement.style.height="100%";mount.replaceChildren(gl.domElement);
   const orbitControl=new OrbitControls(perspective,gl.domElement);controls=orbitControl;orbitControl.enablePan=true;orbitControl.enableRotate=!panRef.current;orbitControl.autoRotateSpeed=.45;orbitControl.mouseButtons.LEFT=panRef.current?T.MOUSE.PAN:T.MOUSE.ROTATE;orbitControl.touches.ONE=panRef.current?T.TOUCH.PAN:T.TOUCH.ROTATE;orbitControl.enableDamping=!reduced();orbitControl.dampingFactor=.10;orbitControl.enabled=orbitRef.current;orbitControl.minDistance=80;orbitControl.maxDistance=1500;orbitControl.rotateSpeed=.65;orbitControl.zoomSpeed=.85;
   orbitControl.target.set(0,0,0);perspective.position.set(0,0,350);orbitControl.update();
   const changed=()=>{dirty=true;};const startOrbit=()=>{tween=null;orbitControl.enableDamping=!reduced();interacting=true;dirty=true;};const endOrbit=()=>{interacting=false;dirty=true;};orbitControl.addEventListener("change",changed);orbitControl.addEventListener("start",startOrbit);orbitControl.addEventListener("end",endOrbit);
   const projectVector=new T.Vector3(),raycaster=new T.Raycaster(),pointer=new T.Vector2();
   function projectLabels(){
    const width=mount.clientWidth,height=mount.clientHeight,targets:NexusLabelTarget[]=[];
    perspective.updateMatrixWorld();
    // Read all projected coordinates and label dimensions first, then write placements.
    // Avoids the former satellite label intercepting the parent world's mesh.
    for(const [id,el] of labels.current){
     const item=nodes.get(id);if(!item){el.style.visibility="hidden";continue;}
     projectVector.copy(item.mesh.position).project(perspective);
     const x=(projectVector.x+1)*width/2,y=(-projectVector.y+1)*height/2;
     const dist=perspective.position.distanceTo(item.mesh.position)||1;
     const radius=item.radius*height/(2*Math.tan(perspective.fov*Math.PI/360)*dist);
     el.dataset.nodeX=x.toFixed(2);el.dataset.nodeY=y.toFixed(2);el.dataset.nodeRadius=radius.toFixed(2);
     const visible=Number.isFinite(x)&&Number.isFinite(y)&&projectVector.z>=-1&&projectVector.z<=1&&x>=-12&&x<=width+12&&y>=-20&&y<=height+12;
     if(!visible){el.style.visibility="hidden";continue;}
     targets.push({id,x,y,radius,width:el.offsetWidth,height:el.offsetHeight,priority:item.node.kind==="world"?4:item.node.kind==="core"?3:item.node.preview?1:2});
    }
    const positions=placeNexusLabels(targets,width,height);
    for(const [id,el] of labels.current){const position=positions.get(id),item=nodes.get(id);el.style.visibility=position?"visible":"hidden";if(!position||!item)continue;el.style.left=position.left.toFixed(1)+"px";el.style.top=position.top.toFixed(1)+"px";el.style.zIndex=String(item.node.kind==="world"?7:item.node.kind==="core"?6:item.node.preview?2:5);}
   }
   function transition(position:Vector,duration:number,target:Vector=origin){
    // OrbitControls can retain damped pan and rotation offsets after pointer-up.
    // Flush those offsets before starting an explicit camera movement; do not
    // let inertia mutate the reviewed target during fit, zoom or Back.
    orbitControl.autoRotate=false;orbitControl.enableDamping=false;orbitControl.update();
    if(!duration){perspective.position.set(position.x,position.y,position.z);orbitControl.target.set(target.x,target.y,target.z);orbitControl.update();orbitControl.enableDamping=!reduced();tween=null;dirty=true;return;}
    tween={from:perspective.position.clone(),to:new T.Vector3(position.x,position.y,position.z),fromTarget:orbitControl.target.clone(),toTarget:new T.Vector3(target.x,target.y,target.z),start:performance.now(),duration};dirty=true;
   }
   function fit(v:View,ms=0){
    const coords=new Map([...nodes].map(([id,n])=>[id,{x:n.mesh.position.x,y:n.mesh.position.y,z:n.mesh.position.z}]));
    const d=v.world==="nexus"?nexusCameraDistance(v.scene.nodes,coords,mount.clientWidth,mount.clientHeight,perspective.fov):nexusRoomCameraDistance(v.scene.nodes,coords,mount.clientWidth,mount.clientHeight,perspective.fov);
    transition(v.world==="nexus"?{x:0,y:0,z:d}:nexusRoomCamera(d),ms);
   }
   function draw(now:number){
    frame=0;if(disposed||failed||document.hidden)return;
    const step=mount.clientWidth<570?1000/30:1000/60;
    if(tween){const t=Math.max(0,Math.min(1,(now-tween.start)/tween.duration)),e=1-Math.pow(1-t,3);perspective.position.lerpVectors(tween.from,tween.to,e);orbitControl.target.lerpVectors(tween.fromTarget,tween.toTarget,e);if(t>=1){tween=null;orbitControl.enableDamping=!reduced();}dirty=true;}
    const delta=lastFrame?Math.min(.05,(now-lastFrame)/1000):0;lastFrame=now;
    orbitControl.autoRotate=nexusAutomaticOrbit(autoRef.current,orbitRef.current,panRef.current,reduced(),interacting,Boolean(tween)||Boolean(enterTimer));
    if(mount.dataset.autoRotation!==String(orbitControl.autoRotate))mount.dataset.autoRotation=String(orbitControl.autoRotate);
    const moving=orbitControl.update(delta);
    let movingLinks=false;
    for(const link of motions){const enabled=!reduced()&&nexusLinkPulse("relationship",link.source,link.target,Date.now());for(let i=0;i<link.particles.length;i++){const p=link.particles[i];if(p.visible!==enabled){p.visible=enabled;dirty=true;}if(enabled){p.position.copy(link.curve.getPoint((now/3200+i*.5)%1));movingLinks=true;}}}
    if((dirty||moving||movingLinks)&&now-lastDraw>=step){gl.render(worldScene,perspective);projectLabels();mount.dataset.geometryCount=String(nodes.size);mount.dataset.cameraTarget=orbitControl.target.toArray().map(v=>v.toFixed(3)).join(",");mount.dataset.cameraPosition=perspective.position.toArray().map(v=>v.toFixed(3)).join(",");dirty=false;lastDraw=now;}
    else if(dirty)projectLabels();
    frame=requestAnimationFrame(draw);
   }
   function startFrame(){if(!frame&&!document.hidden&&!disposed&&!failed){dirty=true;frame=requestAnimationFrame(draw);}}
   const visibility=()=>{if(document.hidden){cancelAnimationFrame(frame);frame=0;lastFrame=0;}else startFrame();};
   const motionChange=()=>{orbitControl.enableDamping=!tween&&!reduced();if(reduced())orbitControl.autoRotate=false;dirty=true;startFrame();};
   const pointerAt=(event:PointerEvent)=>{
    const rect=gl.domElement.getBoundingClientRect();if(!rect.width||!rect.height)return null;
    pointer.set((event.clientX-rect.left)/rect.width*2-1,-(event.clientY-rect.top)/rect.height*2+1);raycaster.setFromCamera(pointer,perspective);
    const shells=[...nodes.values()].map(n=>n.mesh.children[0]).filter((o):o is Three.Object3D=>Boolean(o));
    const hit=raycaster.intersectObjects(shells,false)[0]?.object;
    return hit?.parent?.userData.nexusId as string|undefined??null;
   };
   function onNodeClick(id:string){
    const item=nodes.get(id);if(!item||item.node.kind==="core"||enterTimer)return;
    const current=latest.current;saveCamera(current.key);preSavedKey=current.key;
    if(reduced()){enter.current(id);return;}
    const c=perspective.position,p=item.mesh.position;
    transition({x:c.x*.72+p.x*.28,y:c.y*.72+p.y*.28,z:c.z*.72+p.z*.28},170,{x:p.x*.28,y:p.y*.28,z:p.z*.28});
    enterTimer=setTimeout(()=>{enterTimer=null;if(!disposed&&latest.current.key===current.key)enter.current(id);},180);
   }
   let down:{x:number;y:number;id:number;time:number}|null=null;const touches=new Set<number>();
   const pointerDown=(e:PointerEvent)=>{if(e.pointerType==="touch"){touches.add(e.pointerId);if(touches.size>1){down=null;return;}}if(e.isPrimary&&e.button===0&&!panRef.current)down={x:e.clientX,y:e.clientY,id:e.pointerId,time:performance.now()};};
   const pointerUp=(e:PointerEvent)=>{touches.delete(e.pointerId);const start=down;down=null;if(panRef.current||!start||start.id!==e.pointerId||Math.hypot(start.x-e.clientX,start.y-e.clientY)>8||performance.now()-start.time>700)return;const id=pointerAt(e);if(id)onNodeClick(id);};
   const pointerCancel=(e:PointerEvent)=>{touches.delete(e.pointerId);down=null;};
   const pointerMove=(e:PointerEvent)=>{if(e.pointerType==="touch"||down)return;const id=pointerAt(e)??"";if(id===hoverId)return;hoverId=id;const item=nodes.get(id);setHover(item?item.node.name+" · "+stateLabels[item.node.state]:"");if(item&&item.node.kind!=="core")preview.current?.(item.node.id);gl.domElement.style.cursor=item?"pointer":orbitRef.current?"grab":"default";};
   const leave=()=>{hoverId="";setHover("");};
   gl.domElement.addEventListener("pointerdown",pointerDown);gl.domElement.addEventListener("pointerup",pointerUp);gl.domElement.addEventListener("pointercancel",pointerCancel);gl.domElement.addEventListener("pointermove",pointerMove);gl.domElement.addEventListener("pointerleave",leave);gl.domElement.addEventListener("webglcontextlost",lost,false);document.addEventListener("visibilitychange",visibility);media.addEventListener?.("change",motionChange);
   removeListeners=()=>{gl.domElement.removeEventListener("pointerdown",pointerDown);gl.domElement.removeEventListener("pointerup",pointerUp);gl.domElement.removeEventListener("pointercancel",pointerCancel);gl.domElement.removeEventListener("pointermove",pointerMove);gl.domElement.removeEventListener("pointerleave",leave);gl.domElement.removeEventListener("webglcontextlost",lost,false);document.removeEventListener("visibilitychange",visibility);media.removeEventListener?.("change",motionChange);orbitControl.removeEventListener("change",changed);orbitControl.removeEventListener("start",startOrbit);orbitControl.removeEventListener("end",endOrbit);};
   function rebuildEdges(v:View){
    const signature=v.scene.links.map(l=>l.source+">"+l.target+":"+l.kind).join("|")+"#"+[...nodes].map(([id,n])=>id+":"+n.node.color+":"+n.mesh.position.toArray().map(x=>x.toFixed(3)).join(",")).join("|");
    if(signature===edgeSignature){for(const m of motions){m.source=nodes.get(m.source.id)?.node??m.source;m.target=nodes.get(m.target.id)?.node??m.target;}return;}
    cleanEdges();edgeSignature=signature;const group=new T.Group();edges=group;worldScene.add(group);
    for(const link of v.scene.links){const a=nodes.get(link.source),b=nodes.get(link.target);if(!a||!b)continue;
     const from=a.mesh.position.clone(),to=b.mesh.position.clone(),direction=to.clone().sub(from).normalize();
     from.addScaledVector(direction,a.radius*.87);to.addScaledVector(direction,-b.radius*.87);
     if(from.distanceTo(to)<1)continue;
     const middle=from.clone().lerp(to,.5);if(v.world==="nexus")middle.z+=link.kind==="relationship"?9:3;else middle.y=-24;
     const curve=new T.QuadraticBezierCurve3(from,middle,to);
     const tint=new T.Color(link.kind==="relationship"?"#b6a6ff":b.node.color),thin=b.node.preview;
     const tube=new T.Mesh(new T.TubeGeometry(curve,16,thin?.30:link.kind==="relationship"?.67:.65,6,false),new T.MeshBasicMaterial({color:tint,transparent:true,opacity:thin?.65:.95}));group.add(tube);
     const outer=new T.Mesh(new T.TubeGeometry(curve,14,thin?.80:2.0,5,false),new T.MeshBasicMaterial({color:tint,transparent:true,opacity:thin?.10:.19,depthWrite:false}));group.add(outer);
     if(link.kind==="relationship"){const particles=[0,1].map(()=>{const p=new T.Mesh(new T.SphereGeometry(1.8,8,6),new T.MeshBasicMaterial({color:0xdff8ff}));p.visible=false;group.add(p);return p;});motions.push({curve,particles,source:a.node,target:b.node});}
    }
   }
   function paint(v:View){
    if(disposed||failed||!art)return;
    const changedWorld=previousKey!==v.key;if(changedWorld){clearEnter();if(previousKey&&preSavedKey!==previousKey)saveCamera(previousKey);preSavedKey="";}
    const aspect=mount.clientWidth/Math.max(1,mount.clientHeight);
    const identity=v.scene.nodes.map(n=>n.id).join("|")+"#"+Math.round(aspect*5);
    let cached=layoutCache.current.get(v.key);
    if(!cached||cached.ids!==identity){cached={ids:identity,positions:nexusPositions(v.scene.nodes,v.world==="nexus",aspect)};layoutCache.current.set(v.key,cached);if(layoutCache.current.size>48){const oldest=layoutCache.current.keys().next().value;if(oldest&&oldest!==v.key)layoutCache.current.delete(oldest);}}
    const allowed=new Set(v.scene.nodes.map(n=>n.id));
    for(const [id,item] of nodes)if(!allowed.has(id)){worldScene.remove(item.mesh);item.dispose();nodes.delete(id);}
    for(const n of v.scene.nodes){
     const signature=JSON.stringify([n.kind,n.world,n.name,n.color,n.state,n.preview,v.world==="nexus"]);
     let item=nodes.get(n.id);
     if(!item||item.signature!==signature){if(item){worldScene.remove(item.mesh);item.dispose();}const built=art.node(n,v.world==="nexus");built.mesh.userData.nexusId=n.id;item={node:n,signature,...built};nodes.set(n.id,item);worldScene.add(item.mesh);}
     item.node=n;const p=cached.positions.get(n.id)??origin;item.mesh.position.set(p.x,p.y,p.z);
    }
    const environmentRadius=Math.max(76,...[...nodes.values()].map(n=>Math.hypot(n.mesh.position.x,v.world==="nexus"?n.mesh.position.y:n.mesh.position.z)));
    const envKey=v.key+"#"+Math.round(environmentRadius/5)+"#"+v.scene.nodes[0].color;
    if(environmentKey!==envKey){if(environment){worldScene.remove(environment.group);environment.dispose();}environment=art.environment(v.world,v.scene.nodes[0],environmentRadius);worldScene.add(environment.group);environmentKey=envKey;}
    rebuildEdges(v);
    if(changedWorld){const saved=viewPositions.current.get(v.key);if(saved)transition(saved.position,reduced()||!previousKey?0:380,saved.target);else fit(v,reduced()||!previousKey?0:380);previousKey=v.key;}
    dirty=true;startFrame();
   }
   function resize(){
    if(disposed||failed)return;const width=Math.max(1,mount.clientWidth),height=Math.max(1,mount.clientHeight);
    gl.setPixelRatio(Math.min(window.devicePixelRatio||1,width<570?1.35:1.7));gl.setSize(width,height,false);perspective.aspect=width/height;perspective.updateProjectionMatrix();
    setSize(prev=>prev.width===width&&prev.height===height?prev:{width,height});dirty=true;startFrame();
   }
   controller.current={paint,reset:()=>{clearEnter();fit(latest.current,reduced()?0:230);},zoom:factor=>{const p=perspective.position,t=orbitControl.target,pose=nexusZoomPose({position:{x:p.x,y:p.y,z:p.z},target:{x:t.x,y:t.y,z:t.z}},factor);transition(pose.position,reduced()?0:180,pose.target);},enter:onNodeClick,setOrbit:(enabled,panning)=>{orbitControl.enabled=enabled;orbitControl.enableRotate=!panning;orbitControl.enablePan=true;orbitControl.mouseButtons.LEFT=panning?T.MOUSE.PAN:T.MOUSE.ROTATE;orbitControl.touches.ONE=panning?T.TOUCH.PAN:T.TOUCH.ROTATE;orbitControl.touches.TWO=T.TOUCH.DOLLY_PAN;gl.domElement.style.touchAction=enabled?"none":"pan-y";dirty=true;}};
   resize();paint(latest.current);observer=new ResizeObserver(resize);observer.observe(mount);startFrame();setStatus("ready");
  }).catch(()=>{if(!disposed){failed=true;cleanup();setStatus("unavailable");}});
  return()=>{disposed=true;saveCamera(previousKey);cleanup();};
 },[retry,viewPositions]);
 useEffect(()=>{controller.current?.paint(view);},[view]);
 // Labels mount after WebGL ready. A repaint makes the first projected targets visible.
 useEffect(()=>{if(status==="ready")controller.current?.paint(latest.current);},[status]);
 const movePage=(delta:number)=>setPage(p=>Math.max(0,Math.min(pageData.pages-1,p+delta)));
 return <div className="nexus-scene" data-nexus-state={status}>
   <div className="nexus-scene-top"><span className="nexus-scene-title"><span className="nexus-live-dot"/>{world==="nexus"?"SYSTEM TOPOLOGY":"OPERATIONAL WORLD"}</span><span>{pageData.total? pageData.scene.nodes.length-1+" / "+pageData.total+" visible"+(shownScene.nodes.length>pageData.scene.nodes.length?" · "+(shownScene.nodes.length-pageData.scene.nodes.length)+" linked records":""):"No child records loaded"}</span><span className="nexus-scene-hint">{pan?"Drag to pan · pinch / scroll · select labels":"Orbit · pinch / scroll · tap"}</span></div>
   <div className="nexus-stage">
    {map2dOpen&&<div className="nexus-2d-overlay" data-testid="nexus-2d-map"><div className="nexus-2d-overlay-head"><strong>Neural Constellation · 2D</strong><button type="button" onClick={()=>setMap2dOpen(false)}>Return to 3D</button></div><NexusFallbackCanvas scene={makeNexusScene(records,"nexus")} onEnter={onEnter}/></div>}
    <div ref={host} className={"nexus-canvas "+(!orbit?"nexus-orbit-off":"")} role="region" aria-label="360 degree interactive Command Nexus" data-testid="nexus-canvas"/>
    {status==="ready"&&<div className="nexus-spatial-labels" aria-label="Spatial navigation">{shownScene.nodes.map(n=>n.kind==="core"?<span key={n.id} ref={el=>{if(el)labels.current.set(n.id,el);else labels.current.delete(n.id);}} className="nexus-node-label nexus-core-label"><strong>{n.name}</strong><small>{world==="nexus"?"Command core":stateLabels[n.state]}</small></span>:<button key={n.id} ref={el=>{if(el)labels.current.set(n.id,el);else labels.current.delete(n.id);}} type="button" className={"nexus-node-label"+(n.preview?" nexus-satellite":"")} data-testid={"nexus-spatial-node-"+n.id} data-nexus-state={n.state} title={n.name+" · "+stateLabels[n.state]} aria-label={"Enter "+n.name} onFocus={()=>preview.current?.(n.id)} onPointerEnter={e=>{if(e.pointerType!=="touch")preview.current?.(n.id);}} onClick={()=>controller.current?.enter(n.id)}><strong>{n.name}</strong><small><i style={{background:NEXUS_STATE_COLORS[n.state]}}/>{n.count!==undefined?n.count+" records":stateLabels[n.state]}</small></button>)}</div>}
    {status==="loading"&&<div className="nexus-scene-message" role="status">Opening 3D space…</div>}{status==="unavailable"&&<><NexusFallbackCanvas scene={makeNexusScene(records,"nexus")} onEnter={onEnter}/><div className="nexus-scene-message" role="status">WebGL is unavailable. The 2D map keeps all 18 worlds navigable.</div><button type="button" onClick={()=>setRetry(n=>n+1)}>Retry 3D</button></>}
   </div>
   <div className="nexus-scene-bottom">
   {pageData.pages>1&&<div className="nexus-sector-nav" aria-label="Scene pages"><button type="button" aria-label="Previous scene page" disabled={pageData.index===0} onClick={()=>movePage(-1)}><ChevronLeft size={16}/></button><span><strong>{pageData.label}</strong><small>{pageData.index+1} of {pageData.pages} · all worlds in directory</small></span><button type="button" aria-label="Next scene page" disabled={pageData.index+1>=pageData.pages} onClick={()=>movePage(1)}><ChevronRight size={16}/></button></div>}
   <div className="nexus-scene-footer"><span aria-live="polite">{hover||"Select a world or record"}</span><div className="nexus-buttons"><button type="button" aria-pressed={map2dOpen} onClick={()=>setMap2dOpen(v=>!v)}>{map2dOpen?"3D view":"2D map"}</button><button type="button" aria-label="Zoom in" disabled={status!=="ready"} onClick={()=>controller.current?.zoom(.82)}><Plus size={16}/></button><button type="button" aria-label="Zoom out" disabled={status!=="ready"} onClick={()=>controller.current?.zoom(1.22)}><Minus size={16}/></button><button type="button" aria-label="Reset camera" disabled={status!=="ready"} onClick={()=>controller.current?.reset()}><RotateCcw size={15}/> Fit</button>{world==="nexus"&&size.width>=880&&<button type="button" aria-pressed={branches} aria-label="Toggle linked record branches" onClick={()=>setBranches(v=>!v)}><GitBranch size={15}/> Branches</button>}<button type="button" aria-label="Pan camera" aria-pressed={pan} disabled={status!=="ready"||!orbit} onClick={()=>{setPan(v=>!v);setAutoRotate(false);}}><Hand size={15}/> Pan</button><button type="button" aria-label="Automatic rotation" aria-pressed={autoRotate} disabled={status!=="ready"||!orbit||pan||motionReduced} title={motionReduced?"Automatic rotation disabled by reduced-motion preference":"Optional decorative camera rotation"} onClick={()=>setAutoRotate(v=>!v)}><RotateCw size={15}/> Auto</button><button type="button" aria-pressed={orbit} onClick={()=>{setOrbit(v=>!v);setAutoRotate(false);}}><Move3D size={15}/>{orbit?"Orbit on":"Orbit off"}</button></div></div>
 </div></div>;
}
