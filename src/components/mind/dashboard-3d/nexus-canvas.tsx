import { useEffect,useMemo,useRef,useState,type MutableRefObject } from "react";
import { NEXUS_WORLDS, type NexusNode, type NexusRecord, type NexusScene } from "@/lib/mind/dashboard/nexus-data";
import { nexusPage,nexusOverviewBranches,nexusPositions,nexusCameraDistance,nexusRoomCameraDistance,nexusRoomCamera,nexusLinkPulse,placeNexusLabels,nexusZoomPose,nexusAutomaticOrbit,NEXUS_STATE_COLORS,type NexusVector,type NexusCameraPose,type NexusLabelTarget } from "@/lib/mind/dashboard/nexus-visual-model";
import { ChevronLeft,ChevronRight,Minus,Plus,RotateCcw,Move3D,GitBranch,Hand,RotateCw,Share2 } from "lucide-react";
import { SpatialGraphHud } from "./spatial-graph/spatial-graph-hud";
import { DEFAULT_SPATIAL_PARAMS,easeInOutCubic,nextShape,particleSpeedFromParams,prevShape,routeLiftFromParams,spatialLayout,type SpatialParams,type SpatialShape } from "./spatial-graph/layouts";
import { applyPinchToSpread,pinchDistance,pinchScale,recognizeSwipe,spatialKeyAction,spatialKeyEligible } from "./spatial-graph/gestures";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { bloomTier,createTunedBloomPass,type TunedBloomHandle } from "./postfx";
import { createSpatialDust,type SpatialDustHandle } from "./spatial-graph/spatial-dust";
import { createSpatialBrain,type SpatialBrainHandle } from "./spatial-graph/spatial-brain";
import { createSpatialCity,type SpatialCityHandle } from "./spatial-graph/spatial-city";
import { edgeIsEmphasized,QUIET_COSMOS_STYLE,quietCosmosActive } from "./spatial-graph/cosmos-reference-style";
import type * as Three from "three";
import type { OrbitControls as Orbit } from "three/examples/jsm/controls/OrbitControls.js";
import { NexusConstellation2D } from "./nexus-constellation-2d";
type Vector=NexusVector;
type View={scene:NexusScene;key:string;world:string};
type SceneNode={node:NexusNode;mesh:Three.Group;radius:number;signature:string;dispose:()=>void};
type MotionLink={curve:Three.QuadraticBezierCurve3;particles:Three.Mesh[];source:NexusNode;target:NexusNode};
type Art=ReturnType<typeof import("./nexus-scene-art").createNexusArt>;
const stateLabels={observed:"Observed",active:"Recorded active",attention:"Review",unavailable:"Unavailable",unknown:"Unverified",saved:"Saved"};
type CameraPreset = "overview" | "elevated" | "topdown" | "cinematic";
const PRESET_LABELS: Array<{ id: CameraPreset; key: string; label: string }> = [
  { id: "overview", key: "1", label: "Overview" },
  { id: "elevated", key: "2", label: "Elevated" },
  { id: "topdown", key: "3", label: "Top" },
  { id: "cinematic", key: "4", label: "Side" },
];
const origin={x:0,y:0,z:0};
export function NexusCanvas({scene,records=[],onEnter,onPreview,world,viewPositions,inspector,minimap,focusId}:{scene:NexusScene;records?:readonly NexusRecord[];onEnter:(id:string)=>void;onPreview?:(id:string|null)=>void;world:string;viewPositions:MutableRefObject<Map<string,NexusCameraPose>>;inspector?:import("react").ReactNode;minimap?:import("react").ReactNode;focusId?:string|null}){
 const host=useRef<HTMLDivElement>(null),enter=useRef(onEnter),preview=useRef(onPreview),orbitRef=useRef(true),panRef=useRef(false),autoRef=useRef(false),focusRef=useRef<string|null>(focusId??null);
 const [size,setSize]=useState({width:700,height:430}),[page,setPage]=useState(0),[status,setStatus]=useState<"loading"|"ready"|"unavailable">("loading"),[retry,setRetry]=useState(0),[hover,setHover]=useState(""),[orbit,setOrbit]=useState(true),[branches,setBranches]=useState(true),[pan,setPan]=useState(false),[autoRotate,setAutoRotate]=useState(false),[motionReduced,setMotionReduced]=useState(false),[preset,setPreset]=useState<CameraPreset>("overview");
 const [spatial,setSpatial]=useState(true),[shape,setShape]=useState<SpatialShape>("cosmos"),[params,setParams]=useState<SpatialParams>(DEFAULT_SPATIAL_PARAMS),[clean,setClean]=useState(false),[drawerOpen,setDrawerOpen]=useState(true),[recording,setRecording]=useState(false),[morphing,setMorphing]=useState(false),[pickerOpen,setPickerOpen]=useState(false);
 const worldSeen=useRef(world);const effectivePage=worldSeen.current===world?page:0;
 const pageData=useMemo(()=>nexusPage(scene,world==="nexus",size.width,effectivePage),[scene,world,size.width,effectivePage]);
 const shownScene=useMemo(()=>nexusOverviewBranches(pageData.scene,records,size.width,branches&&world==="nexus"),[pageData.scene,records,size.width,branches,world]);
 const key=world+"#"+pageData.index+"#"+(size.width<570?"compact":size.width<1150?"medium":"wide")+"#"+(branches&&size.width>=880?"branches":"plain");
 const tree=useMemo(()=>{
  const folderCounts=new Map(scene.nodes.filter(n=>n.kind==="world").map(n=>[n.id,n.count]));
  const folders=NEXUS_WORLDS.map(w=>({id:w.id,name:w.name,kind:"world" as const,world:w.id,count:folderCounts.get(w.id)??records.filter(r=>r.world===w.id).length}));
  const notes=records.map(r=>({id:r.id,name:r.name,kind:"record" as const,world:r.world}));
  return [...folders,...notes];
 },[scene.nodes,records]);
 const view=useMemo<View>(()=>({scene:shownScene,key,world}),[shownScene,key,world]);
 const latest=useRef(view);latest.current=view;enter.current=onEnter;preview.current=onPreview;orbitRef.current=orbit;panRef.current=pan;autoRef.current=autoRotate;focusRef.current=focusId??null;
 const spatialRef=useRef(true),shapeRef=useRef<SpatialShape>("cosmos"),paramsRef=useRef<SpatialParams>(DEFAULT_SPATIAL_PARAMS),morphState=useRef<(busy:boolean)=>void>(()=>{});
 spatialRef.current=spatial;shapeRef.current=shape;paramsRef.current=params;morphState.current=setMorphing;
 const labels=useRef(new Map<string,HTMLElement>()),labelsBox=useRef<HTMLDivElement|null>(null);
 const layoutCache=useRef(new Map<string,{ids:string;positions:Map<string,Vector>}>());
 const controller=useRef<{paint:(v:View)=>void;reset:()=>void;zoom:(factor:number)=>void;enter:(id:string)=>void;setOrbit:(enabled:boolean,pan:boolean)=>void;setPreset:(next:CameraPreset)=>void;pose:()=>{position:Vector;target:Vector}|null;hover:(id:string|null)=>void}|null>(null);
 useEffect(()=>{if(worldSeen.current!==world){worldSeen.current=world;setPage(0);setHover("");}},[world]);
 useEffect(()=>{if(page>=pageData.pages)setPage(pageData.pages-1);},[page,pageData.pages]);
 useEffect(()=>{controller.current?.setOrbit(orbit,pan);},[orbit,pan]);
 useEffect(()=>{const media=window.matchMedia("(prefers-reduced-motion: reduce)");const update=()=>{const value=media.matches||document.documentElement.dataset.adrianMotion==="reduce";setMotionReduced(value);if(value)setAutoRotate(false);};update();media.addEventListener?.("change",update);const observer=new MutationObserver(update);observer.observe(document.documentElement,{attributes:true,attributeFilter:["data-adrian-motion"]});return()=>{observer.disconnect();media.removeEventListener?.("change",update);};},[]);
 useEffect(()=>{
  const element=host.current;if(!element)return;const mount:HTMLDivElement=element;
  let disposed=false,failed=false,renderer:Three.WebGLRenderer|null=null,controls:Orbit|null=null,scene3:Three.Scene|null=null,camera:Three.PerspectiveCamera|null=null;
  let observer:ResizeObserver|null=null,frame=0,enterTimer:ReturnType<typeof setTimeout>|null=null,previousKey="",preSavedKey="",dirty=true,lastDraw=0;
  let art:Art|null=null,environment:{group:Three.Group;dispose:()=>void}|null=null,environmentKey="";
  let composer:EffectComposer|null=null,bloomPass:TunedBloomHandle|null=null,dust:SpatialDustHandle|null=null,city:SpatialCityHandle|null=null,brain:SpatialBrainHandle|null=null,dustSig="",citySig="";
  const scratch=new Map<string,Vector>();
  const nodes=new Map<string,SceneNode>();let edges:Three.Group|null=null,motions:MotionLink[]=[];
  let edgeSignature="",hoverId="",tween:{from:Three.Vector3;to:Three.Vector3;fromTarget:Three.Vector3;toTarget:Three.Vector3;start:number;duration:number}|null=null,interacting=false,lastFrame=0;
  let morph:{from:Map<string,Vector>;to:Map<string,Vector>;start:number;duration:number}|null=null,lastApplied:string|null=null,neighborhood:Set<string>|null=null;
  const touchPoints=new Map<number,{x:number;y:number}>();let pinchPrev:number|null=null;
  const touchSamples=()=>[...touchPoints].map(([id,p])=>({id,x:p.x,y:p.y}));
  /* rebound into the WebGL scope once it exists (rebuildEdges/startFrame live there) */
  let rebuildNow:((v:View)=>void)|null=null,frameNow:(()=>void)|null=null;
  let removeListeners:(()=>void)|null=null;
  const media=window.matchMedia("(prefers-reduced-motion: reduce)");
  const reduced=()=>media.matches||document.documentElement.dataset.adrianMotion==="reduce";
  const clearEnter=()=>{if(enterTimer)clearTimeout(enterTimer);enterTimer=null;};
  /* Node scaling = Size slider × hover-neighbourhood emphasis. */
  const scaleFor=(id:string)=>{const base=0.55+paramsRef.current.size*0.9;if(!neighborhood)return base;return neighborhood.has(id)?base*1.14:base*0.7;};
  const applyScales=()=>{for(const [id,item] of nodes)item.mesh.scale.setScalar(scaleFor(id));};
  function setNeighborhood(id:string|null){
   if(!id){if(!neighborhood)return;neighborhood=null;}
   else{const set=new Set([id]);for(const l of latest.current.scene.links){if(l.source===id)set.add(l.target);if(l.target===id)set.add(l.source);}neighborhood=set;}
   applyScales();
   for(const [nid,el] of labels.current)el.style.opacity=!neighborhood||neighborhood.has(nid)?"":"0.3";
   if(nodes.size&&rebuildNow)rebuildNow(latest.current);
   dirty=true;if(frameNow)frameNow();
  }
  const saveCamera=(k:string)=>{if(camera&&controls&&k){const p=camera.position,t=controls.target;viewPositions.current.set(k,{position:{x:p.x,y:p.y,z:p.z},target:{x:t.x,y:t.y,z:t.z}});}};
  const cleanEdges=()=>{if(edges){scene3?.remove(edges);edges.traverse(o=>{const m=o as Three.Mesh;if(m.isMesh){m.geometry.dispose();(Array.isArray(m.material)?m.material:[m.material]).forEach(mat=>mat.dispose());}});edges=null;}motions=[];edgeSignature="";};
  const cleanup=()=>{
   observer?.disconnect();observer=null;clearEnter();cancelAnimationFrame(frame);frame=0;removeListeners?.();removeListeners=null;
   cleanEdges();for(const item of nodes.values()){scene3?.remove(item.mesh);item.dispose();}nodes.clear();
   if(environment){scene3?.remove(environment.group);environment.dispose();environment=null;}controls?.dispose();controls=null;art?.dispose();art=null;
   bloomPass?.dispose();bloomPass=null;try{composer?.dispose?.();}catch{/* composer without dispose */}composer=null;
   dust?.dispose();dust=null;city?.dispose();city=null;brain?.dispose();brain=null;dustSig="";citySig="";
   try{renderer?.dispose();}catch{/* context lost */}renderer=null;scene3=null;camera=null;controller.current=null;rebuildNow=null;frameNow=null;mount.replaceChildren();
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
   /* Reference-grade glow: tuned bloom when motion/health allows, plain
    * render otherwise (reduced motion and weak tiers degrade gracefully). */
   dust=createSpatialDust(worldScene);city=createSpatialCity(worldScene);brain=createSpatialBrain(worldScene);
   const rebuildPostfx=()=>{
    bloomPass?.dispose();bloomPass=null;try{composer?.dispose?.();}catch{/* composer without dispose */}composer=null;
    if(reduced())return;
    const nav=navigator as Navigator & {deviceMemory?:number;connection?:{saveData?:boolean}};
    const tier=bloomTier({narrow:typeof window.matchMedia==="function"&&window.matchMedia("(max-width: 720px)").matches,saveData:nav.connection?.saveData===true,hardwareConcurrency:nav.hardwareConcurrency,deviceMemoryGb:nav.deviceMemory});
    if(tier==="off")return;
    const w=Math.max(1,mount.clientWidth||700),h=Math.max(1,mount.clientHeight||430);
    composer=new EffectComposer(gl);
    composer.addPass(new RenderPass(worldScene,perspective));
    bloomPass=createTunedBloomPass(new T.Vector2(w,h),"healthy",{tier});
    composer.addPass(bloomPass.pass);
    /* Local gain only — scales whatever the tier decided (off stays 0,
       low keeps its ratio) so the reference's stronger glow reads without
       touching the shared bloom-tuning table other scenes depend on. */
    bloomPass.pass.strength*=1.05;
    /* Keep the glow on bright emitters (core, sparkles) only — dim arc
       tubes must stay hairlines the way the reference scene draws them. */
    bloomPass.pass.threshold=0.45;
    // Bloom buffers don't need display DPR — capping keeps software-GL and
    // low-power devices at interactive frame rates without visible loss.
    composer.setPixelRatio(Math.min(gl.getPixelRatio(),1.25));
    composer.setSize(w,h);
   };
   rebuildPostfx();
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
    if(morph){
     const t=Math.min(1,(now-morph.start)/morph.duration),e=easeInOutCubic(t);
     for(const [id,item] of nodes){const b=morph.to.get(id);if(!b)continue;const a=morph.from.get(id)??b;item.mesh.position.set(a.x+(b.x-a.x)*e,a.y+(b.y-a.y)*e,a.z+(b.z-a.z)*e);}
     dirty=true;
     if(t>=1){
      morph=null;morphState.current(false);
      if(edges)edges.visible=true;
      if(!interacting)fit(latest.current,reduced()?0:420);
      paint(latest.current);
     }
    }
    const delta=lastFrame?Math.min(.05,(now-lastFrame)/1000):0;lastFrame=now;
    orbitControl.autoRotate=nexusAutomaticOrbit(autoRef.current,orbitRef.current,panRef.current,reduced(),interacting,Boolean(tween)||Boolean(enterTimer));
    if(mount.dataset.autoRotation!==String(orbitControl.autoRotate))mount.dataset.autoRotation=String(orbitControl.autoRotate);
    const moving=orbitControl.update(delta);
    let movingLinks=false;
    const particlePeriod=particleSpeedFromParams(paramsRef.current);
    for(const link of motions){const enabled=!reduced()&&nexusLinkPulse("relationship",link.source,link.target,Date.now());for(let i=0;i<link.particles.length;i++){const p=link.particles[i];if(p.visible!==enabled){p.visible=enabled;dirty=true;}if(enabled){p.position.copy(link.curve.getPoint((now/particlePeriod+i*.5)%1));movingLinks=true;}}}
    /* Particle continents + city trails ride the live node positions (so they
     * travel with the morph) and keep the field alive while the layer is on. */
    if(dust&&city){
     const tSecs=now/1000;scratch.clear();
     for(const [id,item] of nodes)scratch.set(id,item.mesh.position);
     const spatialOn=spatialRef.current;
     dust.sync(scratch,tSecs,0.55+paramsRef.current.size*0.9,spatialOn);
     city.sync(scratch,tSecs,1+paramsRef.current.stardust*2,spatialOn&&shapeRef.current==="city");
    brain?.sync(scratch,spatialOn&&shapeRef.current==="brain");
     if(spatialOn&&!reduced())dirty=true;
    }
    if((dirty||moving||movingLinks)&&now-lastDraw>=step){if(composer&&spatialRef.current)composer.render();else gl.render(worldScene,perspective);projectLabels();mount.dataset.geometryCount=String(nodes.size);mount.dataset.cameraTarget=orbitControl.target.toArray().map(v=>v.toFixed(3)).join(",");mount.dataset.cameraPosition=perspective.position.toArray().map(v=>v.toFixed(3)).join(",");dirty=false;lastDraw=now;}
    else if(dirty)projectLabels();
    frame=requestAnimationFrame(draw);
   }
   function startFrame(){if(!frame&&!document.hidden&&!disposed&&!failed){dirty=true;frame=requestAnimationFrame(draw);}}
   const visibility=()=>{if(document.hidden){cancelAnimationFrame(frame);frame=0;lastFrame=0;}else startFrame();};
   const motionChange=()=>{orbitControl.enableDamping=!tween&&!reduced();if(reduced())orbitControl.autoRotate=false;rebuildPostfx();dirty=true;startFrame();};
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
   const pointerDown=(e:PointerEvent)=>{if(e.pointerType==="touch"){touches.add(e.pointerId);touchPoints.set(e.pointerId,{x:e.clientX,y:e.clientY});if(touches.size>1){down=null;pinchPrev=pinchDistance(touchSamples());return;}}if(e.isPrimary&&e.button===0&&!panRef.current)down={x:e.clientX,y:e.clientY,id:e.pointerId,time:performance.now()};};
   const pointerUp=(e:PointerEvent)=>{
    touches.delete(e.pointerId);touchPoints.delete(e.pointerId);if(touches.size<2)pinchPrev=null;
    const start=down;down=null;
    /* Fast horizontal flick on the canvas = morph to the next/previous shape. */
    if(e.pointerType==="touch"){
     const ok=Boolean(start)&&start!.id===e.pointerId;
     const dir=ok?recognizeSwipe([{x:start!.x,y:start!.y,time:start!.time},{x:e.clientX,y:e.clientY,time:performance.now()}]):null;
     mount.dataset.lastSwipe=ok?(dir??"short"):"nostart";
     if(ok&&dir){setShape(s=>dir==="left"?nextShape(s):prevShape(s));return;}
    }
    if(panRef.current||!start||start.id!==e.pointerId||Math.hypot(start.x-e.clientX,start.y-e.clientY)>8||performance.now()-start.time>700)return;const id=pointerAt(e);if(id)onNodeClick(id);
   };
   const pointerCancel=(e:PointerEvent)=>{touches.delete(e.pointerId);touchPoints.delete(e.pointerId);if(touches.size<2)pinchPrev=null;down=null;};
   const pointerMove=(e:PointerEvent)=>{
    if(e.pointerType==="touch"){
     touchPoints.set(e.pointerId,{x:e.clientX,y:e.clientY});
     if(touches.size>=2&&pinchPrev!=null){
      const cur=pinchDistance(touchSamples());
      const scale=pinchScale(pinchPrev,cur);
      /* Two-finger pinch gathers (scale<1) and spread explodes the graph. */
      if(scale!==null&&Math.abs(scale-1)>0.004)setParams(p=>({...p,spread:applyPinchToSpread(p.spread,scale)}));
      if(cur!=null)pinchPrev=cur;
     }
     return;
    }
    if(down)return;const id=pointerAt(e)??"";if(id===hoverId)return;hoverId=id;const item=nodes.get(id);setHover(item?item.node.name+" · "+stateLabels[item.node.state]:"");if(item&&item.node.kind!=="core")preview.current?.(item.node.id);setNeighborhood(id||null);gl.domElement.style.cursor=item?"pointer":orbitRef.current?"grab":"default";
   };
   const leave=()=>{hoverId="";setHover("");setNeighborhood(null);};
   /* Trackpad pinch (ctrl + wheel) is the pointer equivalent of the touch
    * gesture: fingers apart explodes, fingers together gathers. Plain wheel
    * still dollies the camera. */
   const onWheel=(e:WheelEvent)=>{if(!e.ctrlKey||!spatialRef.current)return;e.preventDefault();setParams(p=>({...p,spread:applyPinchToSpread(p.spread,e.deltaY>0?0.92:1.08)}));};
   gl.domElement.addEventListener("pointerdown",pointerDown);gl.domElement.addEventListener("pointerup",pointerUp);gl.domElement.addEventListener("pointercancel",pointerCancel);gl.domElement.addEventListener("pointermove",pointerMove);gl.domElement.addEventListener("pointerleave",leave);gl.domElement.addEventListener("wheel",onWheel,{passive:false});gl.domElement.addEventListener("webglcontextlost",lost,false);document.addEventListener("visibilitychange",visibility);media.addEventListener?.("change",motionChange);
   removeListeners=()=>{gl.domElement.removeEventListener("pointerdown",pointerDown);gl.domElement.removeEventListener("pointerup",pointerUp);gl.domElement.removeEventListener("pointercancel",pointerCancel);gl.domElement.removeEventListener("pointermove",pointerMove);gl.domElement.removeEventListener("pointerleave",leave);gl.domElement.removeEventListener("wheel",onWheel);gl.domElement.removeEventListener("webglcontextlost",lost,false);document.removeEventListener("visibilitychange",visibility);media.removeEventListener?.("change",motionChange);orbitControl.removeEventListener("change",changed);orbitControl.removeEventListener("start",startOrbit);orbitControl.removeEventListener("end",endOrbit);};
   function rebuildEdges(v:View){
    const activeFocus=focusRef.current??"";
    const quietCosmos=quietCosmosActive(v.world,spatialRef.current,shapeRef.current);
    const signature=(quietCosmos?"quiet-cosmos":"full-art")+"#"+activeFocus+"~"+(hoverId||"-")+"~"+v.scene.links.map(l=>l.source+">"+l.target+":"+l.kind).join("|")+"#"+[...nodes].map(([id,n])=>id+":"+n.node.color+":"+n.mesh.position.toArray().map(x=>x.toFixed(3)).join(",")).join("|");
    if(signature===edgeSignature){for(const m of motions){m.source=nodes.get(m.source.id)?.node??m.source;m.target=nodes.get(m.target.id)?.node??m.target;}if(edges)edges.visible=!morph;return;}
    cleanEdges();edgeSignature=signature;const group=new T.Group();edges=group;worldScene.add(group);
    const lift=routeLiftFromParams(paramsRef.current);
    const hoverSet=hoverId&&!activeFocus?neighborhood:null;
    for(const link of v.scene.links){const a=nodes.get(link.source),b=nodes.get(link.target);if(!a||!b)continue;
     const from=a.mesh.position.clone(),to=b.mesh.position.clone(),direction=to.clone().sub(from).normalize();
     from.addScaledVector(direction,a.radius*.87);to.addScaledVector(direction,-b.radius*.87);
     if(from.distanceTo(to)<1)continue;
     const middle=from.clone().lerp(to,.5);if(v.world==="nexus")middle.z+=link.kind==="relationship"?lift*.25:lift*.084;else middle.y=-12-lift*.334;
     const curve=new T.QuadraticBezierCurve3(from,middle,to);
     const focusHit=!activeFocus||link.source===activeFocus||link.target===activeFocus;
     const hoverHit=!hoverSet||hoverSet.has(link.source)||hoverSet.has(link.target);
     const filtered=Boolean(activeFocus||hoverSet);
     const isFocused=edgeIsEmphasized(quietCosmos,filtered,focusHit,hoverHit);
     const tint=new T.Color(activeFocus&&isFocused?"#67e8f9":link.kind==="relationship"?"#b6a6ff":b.node.color),thin=b.node.preview;
     const baseOpacity=thin?.65:.95;
     /* Root cosmos links rest as true hairlines; selection/hover restores their
       strength, while Graph-off keeps the prior bright dashboard treatment. */
     const restOn=spatialRef.current;
     const restingOpacity=quietCosmos?QUIET_COSMOS_STYLE.edgeOpacity:restOn?.09:.14;
     const restingGlow=quietCosmos?QUIET_COSMOS_STYLE.edgeGlowOpacity:restOn?.015:.03;
     const tubeRadius=activeFocus&&isFocused?.92:thin?.30:quietCosmos?QUIET_COSMOS_STYLE.edgeTubeRadius:link.kind==="relationship"?.67:.65;
     const glowRadius=activeFocus&&isFocused?2.6:thin?.80:quietCosmos?QUIET_COSMOS_STYLE.edgeGlowRadius:2.0;
     const tube=new T.Mesh(new T.TubeGeometry(curve,16,tubeRadius,6,false),new T.MeshBasicMaterial({color:tint,transparent:true,opacity:isFocused?baseOpacity:restingOpacity}));group.add(tube);
     const outer=new T.Mesh(new T.TubeGeometry(curve,14,glowRadius,5,false),new T.MeshBasicMaterial({color:tint,transparent:true,opacity:isFocused?(thin?.12:.22):restingGlow,depthWrite:false}));group.add(outer);
     if(link.kind==="relationship"){const particles=[0,1].map(()=>{const p=new T.Mesh(new T.SphereGeometry(1.8,8,6),new T.MeshBasicMaterial({color:0xdff8ff}));p.visible=false;group.add(p);return p;});motions.push({curve,particles,source:a.node,target:b.node});}
    }
    if(edges)edges.visible=!morph;
   }
   function paint(v:View){
    if(disposed||failed||!art)return;
    const changedWorld=previousKey!==v.key;if(changedWorld){clearEnter();if(previousKey&&preSavedKey!==previousKey)saveCamera(previousKey);preSavedKey="";}
    const aspect=mount.clientWidth/Math.max(1,mount.clientHeight);
    const spatialOn=spatialRef.current,paramsNow=paramsRef.current;
    const quietCosmos=quietCosmosActive(v.world,spatialOn,shapeRef.current);
    worldScene.backgroundIntensity=quietCosmos?QUIET_COSMOS_STYLE.backgroundIntensity:1;
    mount.dataset.spatialStyle=spatialOn?(quietCosmos?"quiet-cosmos":shapeRef.current):"base";
    const layoutKey=spatialOn?("s:"+shapeRef.current+"#"+JSON.stringify(paramsNow)):"base";
    const identity=v.scene.nodes.map(n=>n.id).join("|")+"#"+Math.round(aspect*5)+"#"+layoutKey;
    let cached=layoutCache.current.get(v.key);
    if(!cached||cached.ids!==identity){cached={ids:identity,positions:spatialOn?spatialLayout(shapeRef.current,v.scene.nodes,paramsNow):nexusPositions(v.scene.nodes,v.world==="nexus",aspect)};layoutCache.current.set(v.key,cached);if(layoutCache.current.size>48){const oldest=layoutCache.current.keys().next().value;if(oldest&&oldest!==v.key)layoutCache.current.delete(oldest);}}
    const allowed=new Set(v.scene.nodes.map(n=>n.id));
    for(const [id,item] of nodes)if(!allowed.has(id)){worldScene.remove(item.mesh);item.dispose();nodes.delete(id);}
    /* Shape-level changes morph (nodes glide to the new formation); parameter
     * changes snap so sliders and pinch stay live under the finger. */
    const applied=spatialOn?("s:"+shapeRef.current):"base";
    if(lastApplied!==null&&applied!==lastApplied&&!reduced()&&nodes.size>0){
     const from=new Map<string,Vector>();
     for(const [id,item] of nodes)from.set(id,{x:item.mesh.position.x,y:item.mesh.position.y,z:item.mesh.position.z});
     morph={from,to:new Map(cached.positions),start:performance.now(),duration:780};
     morphState.current(true);
     if(edges)edges.visible=false;
    }else if(morph){
     morph=null;morphState.current(false);edgeSignature="";if(edges)edges.visible=true;
    }
    lastApplied=applied;
    mount.dataset.spatialShape=applied;
    mount.dataset.spatialSpread=paramsNow.spread.toFixed(2);
    mount.dataset.spatialMorphing=morph?"1":"0";
    gl.toneMappingExposure=1.05+paramsNow.atmosphere*0.43;
    for(const n of v.scene.nodes){
     const signature=JSON.stringify([n.kind,n.world,n.name,n.color,n.state,n.preview,v.world==="nexus",quietCosmos]);
     let item=nodes.get(n.id);
     if(!item||item.signature!==signature){if(item){worldScene.remove(item.mesh);item.dispose();}const built=art.node(n,v.world==="nexus",quietCosmos);built.mesh.userData.nexusId=n.id;item={node:n,signature,...built};nodes.set(n.id,item);worldScene.add(item.mesh);}
     item.node=n;
     if(!morph||!morph.from.has(n.id)){const p=cached.positions.get(n.id)??origin;item.mesh.position.set(p.x,p.y,p.z);}
     item.mesh.scale.setScalar(scaleFor(n.id));
    }
    /* Rebuild particle art only when the node set/colors change. */
    const nodesSig=v.scene.nodes.map(n=>n.id+":"+n.color).join("|");
    const wantDust=spatialOn?nodesSig:"",wantCity=spatialOn&&shapeRef.current==="city"?nodesSig:"";
    if(wantDust!==dustSig){dustSig=wantDust;if(dust&&wantDust)dust.rebuild(v.scene.nodes.map(n=>({id:n.id,color:n.color})));}
    if(wantCity!==citySig){citySig=wantCity;if(city&&wantCity)city.rebuild(v.scene.nodes.map(n=>({id:n.id,color:n.color})));}
    mount.dataset.spatialArt=spatialOn?(shapeRef.current==="city"?"dust+city":shapeRef.current==="brain"?"dust+brain":"dust"):"off";
    const environmentRadius=Math.max(76,...[...nodes.values()].map(n=>Math.hypot(n.mesh.position.x,v.world==="nexus"?n.mesh.position.y:n.mesh.position.z)));
    const envKey=v.key+"#"+Math.round(environmentRadius/5)+"#"+v.scene.nodes[0].color+"#"+spatialOn+"#"+quietCosmos;
    if(environmentKey!==envKey){if(environment){worldScene.remove(environment.group);environment.dispose();}environment=art.environment(v.world,v.scene.nodes[0],environmentRadius,quietCosmos);worldScene.add(environment.group);environmentKey=envKey;}
    /* Preserve the existing spatial-only fade for planar environment rings in
       every world. The root cosmos adds its extra calm factor inside art.ts. */
    if(environment){environment.group.traverse(o=>{const mesh=o as Three.Mesh;if(!mesh.isMesh)return;const m=mesh.material as Three.MeshBasicMaterial;if(mesh.geometry.type==="RingGeometry"){if(m.userData.origOpacity===undefined)m.userData.origOpacity=m.opacity;m.opacity=spatialOn?m.userData.origOpacity*.45:m.userData.origOpacity;}});}
    rebuildEdges(v);
    if(changedWorld){const saved=viewPositions.current.get(v.key);if(saved)transition(saved.position,reduced()||!previousKey?0:380,saved.target);else fit(v,reduced()||!previousKey?0:380);previousKey=v.key;}
    dirty=true;startFrame();
   }
   function resize(){
    if(disposed||failed)return;const width=Math.max(1,mount.clientWidth),height=Math.max(1,mount.clientHeight);
    const pr=Math.min(window.devicePixelRatio||1,width<570?1.35:1.7);
    gl.setPixelRatio(pr);gl.setSize(width,height,false);perspective.aspect=width/height;perspective.updateProjectionMatrix();
    if(composer){composer.setPixelRatio(Math.min(pr,1.25));composer.setSize(width,height);}
    bloomPass?.setSize(width,height);
    setSize(prev=>prev.width===width&&prev.height===height?prev:{width,height});dirty=true;startFrame();
   }
   controller.current={paint,reset:()=>{clearEnter();setPreset("overview");fit(latest.current,reduced()?0:230);},zoom:factor=>{const p=perspective.position,t=orbitControl.target,pose=nexusZoomPose({position:{x:p.x,y:p.y,z:p.z},target:{x:t.x,y:t.y,z:t.z}},factor);transition(pose.position,reduced()?0:180,pose.target);},enter:onNodeClick,setOrbit:(enabled,panning)=>{orbitControl.enabled=enabled;orbitControl.enableRotate=!panning;orbitControl.enablePan=true;orbitControl.mouseButtons.LEFT=panning?T.MOUSE.PAN:T.MOUSE.ROTATE;orbitControl.touches.ONE=panning?T.TOUCH.PAN:T.TOUCH.ROTATE;orbitControl.touches.TWO=T.TOUCH.DOLLY_PAN;gl.domElement.style.touchAction=enabled?"none":"pan-y";dirty=true;},setPreset:(next)=>{clearEnter();const coords=new Map([...nodes].map(([id,n])=>[id,{x:n.mesh.position.x,y:n.mesh.position.y,z:n.mesh.position.z}]));const v=latest.current;const d=v.world==="nexus"?nexusCameraDistance(v.scene.nodes,coords,mount.clientWidth,mount.clientHeight,perspective.fov):nexusRoomCameraDistance(v.scene.nodes,coords,mount.clientWidth,mount.clientHeight,perspective.fov);const ms=reduced()?0:340;if(next==="overview")transition(v.world==="nexus"?{x:0,y:0,z:d}:nexusRoomCamera(d),ms);else if(next==="elevated")transition({x:d*.32,y:d*.56,z:d*.76},ms);else if(next==="topdown")transition({x:0,y:v.world==="nexus"?d*.96:d*.98,z:v.world==="nexus"?d*.28:d*.18},ms);else transition({x:d*.82,y:d*.20,z:d*.54},ms);setPreset(next);},pose:()=>camera&&controls?{position:{x:camera.position.x,y:camera.position.y,z:camera.position.z},target:{x:controls.target.x,y:controls.target.y,z:controls.target.z}}:null,hover:setNeighborhood};
   rebuildNow=v=>rebuildEdges(v);frameNow=()=>startFrame();
   resize();paint(latest.current);observer=new ResizeObserver(resize);observer.observe(mount);startFrame();setStatus("ready");
  }).catch(()=>{if(!disposed){failed=true;cleanup();setStatus("unavailable");}});
  return()=>{disposed=true;saveCamera(previousKey);cleanup();};
 },[retry,viewPositions]);
 useEffect(()=>{controller.current?.paint(view);},[view,focusId,shape,params,spatial]);
 // Labels mount after WebGL ready. A repaint makes the first projected targets visible.
  useEffect(()=>{if(status==="ready")controller.current?.paint(latest.current);},[status]);
  /* Native bridge: React's synthetic pointerenter can be skipped when the
     pointer arrives from the WebGL canvas (event-order quirk) — a bubbling
     pointerover on the labels box dims the neighbourhood no matter where
     the cursor came from. React's own handlers stay (idempotent). */
  useEffect(()=>{
   const el=labelsBox.current;if(!el)return;
   const over=(e:PointerEvent)=>{
    if(e.pointerType==="touch")return;
    const btn=(e.target as HTMLElement).closest<HTMLElement>("[data-testid^='nexus-spatial-node-']");
    if(!btn)return;
    const id=(btn.getAttribute("data-testid")??"").slice("nexus-spatial-node-".length);
    if(!id)return;
    preview.current?.(id);
    controller.current?.hover(id);
   };
   el.addEventListener("pointerover",over);
   return()=>el.removeEventListener("pointerover",over);
  },[status]);
 useEffect(()=>{
  if(status!=="ready")return;
  const onKey=(e:KeyboardEvent)=>{
   if(e.metaKey||e.ctrlKey||e.altKey||e.target instanceof HTMLInputElement||e.target instanceof HTMLTextAreaElement||e.target instanceof HTMLSelectElement||document.querySelector("[data-testid='os-command-palette']"))return;
   if(e.key==="1")controller.current?.setPreset("overview");
   else if(e.key==="2")controller.current?.setPreset("elevated");
   else if(e.key==="3")controller.current?.setPreset("topdown");
   else if(e.key==="4")controller.current?.setPreset("cinematic");
   else if(e.key.toLowerCase()==="r")controller.current?.reset();
  };
  window.addEventListener("keydown",onKey);
  return()=>window.removeEventListener("keydown",onKey);
 },[status]);
 /* Spatial layer keys — space morphs, c cleans, o orbits, ⇧R records, [ ] cycle
  * shapes. Plain r is deliberately NOT claimed: it stays camera reset. */
 useEffect(()=>{
  if(status!=="ready")return;
  const onKey=(e:KeyboardEvent)=>{
   if(!spatialKeyEligible(e.target,Boolean(document.querySelector("[data-testid='os-command-palette']"))))return;
   const action=spatialKeyAction(e.key,e.shiftKey,e.metaKey||e.ctrlKey);
   if(!action)return;
   e.preventDefault();
   if(action==="clean")setClean(v=>!v);
   else if(action==="orbit"){setOrbit(v=>!v);setAutoRotate(false);}
   else if(action==="record")setRecording(v=>!v);
   else if(action==="morph-next")setShape(s=>nextShape(s));
   else if(action==="morph-prev")setShape(s=>prevShape(s));
   else if(action==="pick-shape")setPickerOpen(v=>!v);
   else if(action==="spread-in")setParams(p=>({...p,spread:Math.max(0,p.spread-0.18)}));
   else if(action==="spread-out")setParams(p=>({...p,spread:Math.min(1.6,p.spread+0.18)}));
   else if(action==="focus-drawer")setDrawerOpen(true);
   else if(action==="focus-tree")document.querySelector<HTMLInputElement>(".sg-search input")?.focus();
  };
  window.addEventListener("keydown",onKey);
  return()=>window.removeEventListener("keydown",onKey);
 },[status]);
 /* Camera path recorder — captures real poses while armed and downloads the
  * track on stop. Nothing is recorded while the flag is off. */
 useEffect(()=>{
  if(!recording)return;
  const poses:Array<{t:number;position:Vector;target:Vector}>=[];
  const id=window.setInterval(()=>{const pose=controller.current?.pose();if(pose)poses.push({t:Date.now(),...pose});},400);
  return()=>{window.clearInterval(id);if(!poses.length)return;try{
   const blob=new Blob([JSON.stringify({kind:"nexus-camera-path",shapes:[shape],poses},null,2)],{type:"application/json"});
   const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download="nexus-camera-path.json";a.click();URL.revokeObjectURL(url);
  }catch{/* download unavailable */}};
 },[recording,shape]);
 /* Colour slider rotates the scene hue as a whole. */
 useEffect(()=>{const el=host.current;if(!el)return;const deg=Math.round(params.hue*360);el.style.filter=deg?`hue-rotate(${deg}deg)`:"";},[params.hue]);
 const movePage=(delta:number)=>setPage(p=>Math.max(0,Math.min(pageData.pages-1,p+delta)));
 return <div className="nexus-scene" data-nexus-state={status}>
   <div className="nexus-scene-top"><span className="nexus-scene-title"><span className="nexus-live-dot"/>{world==="nexus"?"SYSTEM TOPOLOGY":"OPERATIONAL WORLD"}</span><div className="nexus-preset-bar" role="group" aria-label="Camera angle presets">{PRESET_LABELS.map(item=><button key={item.id} type="button" aria-pressed={preset===item.id} disabled={status!=="ready"} onClick={()=>controller.current?.setPreset(item.id)} title={`${item.label} view (Key ${item.key})`}><kbd>{item.key}</kbd>{item.label}</button>)}</div><span className="nexus-scene-hint">{pan?"Drag to pan · pinch / scroll · select labels":"Orbit · pinch / scroll · 1–4 presets"}</span></div>
   <div className="nexus-stage" data-spatial-active={spatial ? "true" : "false"}>
    <div ref={host} className={"nexus-canvas "+(!orbit?"nexus-orbit-off":"")} role="region" aria-label="360 degree interactive Command Nexus" data-testid="nexus-canvas"/>
    <div className="nexus-stage-hud" aria-hidden="true"><span>{shownScene.nodes.length} nodes</span><i>·</i><span>{shownScene.links.length} links</span><i>·</i><span>{preset.toUpperCase()}</span></div>
    {inspector}
    {minimap}
    {spatial&&<SpatialGraphHud
      tree={tree}
      shape={shape}
      params={params}
      morphing={morphing}
      recording={recording}
      clean={clean}
      drawerOpen={drawerOpen}
      pickerOpen={pickerOpen}
      onPicker={setPickerOpen}
      activeWorld={shownScene.nodes[0]?.world??world}
      toggles={[
        {id:"orbit",label:"Camera orbit",pressed:orbit,onToggle:()=>{setOrbit(v=>!v);setAutoRotate(false);}},
        {id:"branches",label:"Linked branches",pressed:branches,onToggle:()=>setBranches(v=>!v)},
        {id:"auto",label:"Auto rotation",pressed:autoRotate,onToggle:()=>setAutoRotate(v=>!v)},
      ]}
      onShape={s=>{setShape(s);setPickerOpen(false);}}
      onMorph={()=>setShape(s=>nextShape(s))}
      onRecord={()=>setRecording(v=>!v)}
      onClean={()=>setClean(v=>!v)}
      onDrawer={setDrawerOpen}
      onEnter={id=>{if(shownScene.nodes.some(n=>n.id===id))controller.current?.enter(id);else enter.current(id);}}
      onParam={(k,v)=>setParams(p=>({...p,[k]:v}))}
      onResetParams={()=>setParams(DEFAULT_SPATIAL_PARAMS)}
    />}
    <span className="nexus-reticle-bl" aria-hidden="true"/>
    <span className="nexus-reticle-br" aria-hidden="true"/>
    {status==="ready"&&<div className="nexus-spatial-labels" ref={labelsBox} aria-label="Spatial navigation">{shownScene.nodes.map(n=>n.kind==="core"?<span key={n.id} ref={el=>{if(el)labels.current.set(n.id,el);else labels.current.delete(n.id);}} className="nexus-node-label nexus-core-label"><strong>{n.name}</strong><small>{world==="nexus"?"Command core":stateLabels[n.state]}</small></span>:<button key={n.id} ref={el=>{if(el)labels.current.set(n.id,el);else labels.current.delete(n.id);}} type="button" className={"nexus-node-label"+(n.preview?" nexus-satellite":"")} data-testid={"nexus-spatial-node-"+n.id} data-nexus-enter={"nexus-enter-"+n.id} data-nexus-state={n.state} title={"Enter "+n.name+" · "+stateLabels[n.state]} aria-label={n.name+" "+(n.count!==undefined?n.count+" records":stateLabels[n.state])} onFocus={()=>{preview.current?.(n.id);controller.current?.hover(n.id);}} onBlur={()=>controller.current?.hover(null)} onPointerEnter={e=>{if(e.pointerType!=="touch"){preview.current?.(n.id);controller.current?.hover(n.id);}}} onPointerLeave={()=>controller.current?.hover(null)} onClick={()=>controller.current?.enter(n.id)}><strong>{n.name}</strong>{" "}<small><i style={{background:NEXUS_STATE_COLORS[n.state]}}/>{n.count!==undefined?n.count+" records":stateLabels[n.state]}</small></button>)}</div>}
    {status!=="ready"&&<div className="nexus-2d-fallback-wrap"><NexusConstellation2D scene={scene} records={records} world={world} onEnter={id=>enter.current(id)} onPreview={id=>preview.current?.(id)}/><div className="nexus-2d-retry"><span role="status">{status==="loading"?"2D fallback ready · 3D loading":"2D fallback active · all worlds remain navigable"}</span>{status==="unavailable"&&<button type="button" onClick={()=>setRetry(n=>n+1)}>Retry 3D</button>}</div></div>}
   </div>
   <div className="nexus-scene-bottom">
   {pageData.pages>1&&<div className="nexus-sector-nav" aria-label="Scene pages"><button type="button" aria-label="Previous scene page" disabled={pageData.index===0} onClick={()=>movePage(-1)}><ChevronLeft size={16}/></button><span><strong>{pageData.label}</strong><small>{pageData.index+1} of {pageData.pages} · all worlds in directory</small></span><button type="button" aria-label="Next scene page" disabled={pageData.index+1>=pageData.pages} onClick={()=>movePage(1)}><ChevronRight size={16}/></button></div>}
   <div className="nexus-scene-footer"><span aria-live="polite">{hover||"Select a world or record"}</span><div className="nexus-buttons"><button type="button" aria-label="Zoom in" disabled={status!=="ready"} onClick={()=>controller.current?.zoom(.82)}><Plus size={16}/></button><button type="button" aria-label="Zoom out" disabled={status!=="ready"} onClick={()=>controller.current?.zoom(1.22)}><Minus size={16}/></button><button type="button" aria-label="Fit — reset camera to the default view" disabled={status!=="ready"} onClick={()=>controller.current?.reset()}><RotateCcw size={15}/> Fit</button>{world==="nexus"&&size.width>=880&&<button type="button" aria-pressed={branches} aria-label="Toggle linked record branches" onClick={()=>setBranches(v=>!v)}><GitBranch size={15}/> Branches</button>}<button type="button" aria-label="Pan camera" aria-pressed={pan} disabled={status!=="ready"||!orbit} onClick={()=>{setPan(v=>!v);setAutoRotate(false);}}><Hand size={15}/> Pan</button><button type="button" aria-label="Auto — automatic rotation" aria-pressed={autoRotate} disabled={status!=="ready"||!orbit||pan||motionReduced} title={motionReduced?"Automatic rotation disabled by reduced-motion preference":"Optional decorative camera rotation"} onClick={()=>setAutoRotate(v=>!v)}><RotateCw size={15}/> Auto</button><button type="button" aria-pressed={orbit} onClick={()=>{setOrbit(v=>!v);setAutoRotate(false);}}><Move3D size={15}/>{orbit?"Orbit on":"Orbit off"}</button><button type="button" aria-pressed={spatial} aria-label="Toggle spatial graph layer" data-testid="sg-toggle" onClick={()=>setSpatial(v=>!v)}><Share2 size={15}/> Graph</button></div></div>
 </div></div>;
}
