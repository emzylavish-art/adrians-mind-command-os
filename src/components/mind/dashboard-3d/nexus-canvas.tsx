import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { NexusNode, NexusScene } from "@/lib/mind/dashboard/nexus-data";

type Vector={x:number;y:number;z:number};
type Positioned=NexusNode & {x?:number;y?:number;z?:number;fx?:number;fy?:number;fz?:number};
type SceneLink=NexusScene["links"][number];
type GraphApi={
  backgroundColor:(c:string)=>GraphApi;showNavInfo:(v:boolean)=>GraphApi;nodeId:(id:string)=>GraphApi;
  nodeLabel:(fn:(n:Positioned)=>string)=>GraphApi;nodeVal:(fn:(n:Positioned)=>number)=>GraphApi;
  nodeColor:(fn:(n:Positioned)=>string)=>GraphApi;nodeThreeObject:(fn:(n:Positioned)=>import("three").Object3D)=>GraphApi;
  linkColor:(fn:(l:SceneLink)=>string)=>GraphApi;linkWidth:(fn:(l:SceneLink)=>number)=>GraphApi;
  cooldownTicks:(ticks:number)=>GraphApi;onNodeClick:(fn:(n:Positioned)=>void)=>GraphApi;
  onNodeHover:(fn:(n:Positioned|null)=>void)=>GraphApi;
  graphData:(g:{nodes:Positioned[];links:SceneLink[]})=>GraphApi;
  cameraPosition:{():Vector;(p:Vector,target:Vector,ms:number):GraphApi};
  width:(n:number)=>GraphApi;height:(n:number)=>GraphApi;
  scene:()=>import("three").Scene;
  pauseAnimation:()=>GraphApi;resumeAnimation:()=>GraphApi;_destructor:()=>void;
};
const SAFE=(v:string)=>v.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]??c));
/** Stable spherical layout. Fixed positions keep the map from rearranging on every event. */
function layout(scene:NexusScene,positions:Map<string,Vector>):Positioned[]{
  const count=Math.max(1,scene.nodes.length-1);const radius=count>24?148:count>12?112:83;
  return scene.nodes.map((node,i)=>{
    if(i===0)return {...node,x:0,y:0,z:0,fx:0,fy:0,fz:0};
    const t=(i-0.5)/count, y=1-2*t, angle=i*Math.PI*(3-Math.sqrt(5)), r=Math.sqrt(Math.max(0,1-y*y));
    const p=positions.get(node.id)??{x:Math.cos(angle)*r*radius,y:y*radius,z:Math.sin(angle)*r*radius};
    if(!positions.has(node.id))positions.set(node.id,p);
    return {...node,...p,fx:p.x,fy:p.y,fz:p.z};
  });
}
export function NexusCanvas({scene,onEnter,world,viewPositions}:{scene:NexusScene;onEnter:(id:string)=>void;world:string;viewPositions:MutableRefObject<Map<string,Vector>>}){
  const host=useRef<HTMLDivElement>(null),api=useRef<GraphApi|null>(null),latest=useRef(scene),enter=useRef(onEnter),worldRef=useRef(world),previous=useRef(world);
  const renderRef=useRef<((s:NexusScene)=>void)|null>(null);
  latest.current=scene;enter.current=onEnter;worldRef.current=world;
  const layouts=useRef(new Map<string,Map<string,Vector>>());
  const [status,setStatus]=useState<"loading"|"ready"|"unavailable">("loading");const [retry,setRetry]=useState(0);const [hover,setHover]=useState("");
  const [orbit,setOrbit]=useState(true);
  useEffect(()=>{
    const mount=host.current;if(!mount)return;
    let disposed=false,instance:GraphApi|null=null,observer:ResizeObserver|null=null;
    const objects=new Map<string,{signature:string;mesh:import("three").Group;dispose:()=>void}>();
    let disposeEnvironment:(()=>void)|null=null;let environmentWorld="";let backdrop:import("three").Texture|null=null;
    const motion=window.matchMedia("(prefers-reduced-motion: reduce)");
    const clean=()=>{observer?.disconnect();disposeEnvironment?.();disposeEnvironment=null;backdrop?.dispose();backdrop=null;if(instance){try{instance._destructor();}catch{/* unavailable renderer */}}instance=null;api.current=null;renderRef.current=null;for(const obj of objects.values())obj.dispose();objects.clear();mount.replaceChildren();};
    const lost=(event:Event)=>{event.preventDefault();clean();if(!disposed)setStatus("unavailable");};
    const visibility=()=>{if(document.hidden)instance?.pauseAnimation();else instance?.resumeAnimation();};
    mount.addEventListener("webglcontextlost",lost,true);document.addEventListener("visibilitychange",visibility);
    setStatus("loading");
    void Promise.all([import("3d-force-graph"),import("three")]).then(([module,T])=>{
      if(disposed)return;
      const createObject=(n:Positioned)=>{
        const signature=JSON.stringify([n.name,n.color,n.kind,n.state,n.count]);
        const existing=objects.get(n.id);if(existing?.signature===signature)return existing.mesh;
        if(existing){existing.dispose();objects.delete(n.id);}
        const core=n.kind==="core",worldNode=n.kind==="world",radius=core?19:worldNode?10:5.6;
        const mesh=new T.Group(),color=new T.Color(n.color);
        const sphere=new T.SphereGeometry(radius,24,16);
        const material=new T.MeshPhongMaterial({color,emissive:color,emissiveIntensity:n.state==="active"?0.55:core?0.26:0.12,shininess:95,specular:0xffffff,transparent:true,opacity:0.93});
        mesh.add(new T.Mesh(sphere,material));
        // Distinct node geometry makes the role legible even before its label.
        const shape=core?null:worldNode?new T.IcosahedronGeometry(radius*1.16,1):new T.OctahedronGeometry(radius*1.22,0);
        const shapeMat=shape?new T.MeshBasicMaterial({color,wireframe:true,transparent:true,opacity:worldNode?0.23:0.13}):null;
        if(shape&&shapeMat)mesh.add(new T.Mesh(shape,shapeMat));
        const halo=new T.SphereGeometry(radius*1.11,20,12);
        const rim=new T.MeshBasicMaterial({color,transparent:true,opacity:0.12,side:T.BackSide,depthWrite:false});
        mesh.add(new T.Mesh(halo,rim));
        const ringGeo=new T.TorusGeometry(radius*1.42,core?0.40:0.23,8,48);
        const ringMat=new T.MeshBasicMaterial({color,transparent:true,opacity:core?0.66:0.36});
        const ring=new T.Mesh(ringGeo,ringMat);ring.rotation.x=Math.PI/2.4;ring.rotation.y=0.32;mesh.add(ring);
        // A separate status light avoids treating category colors as health.
        const stateColor={observed:"#34d399",active:"#67e8f9",attention:"#fbbf24",unavailable:"#fb7185",unknown:"#94a3b8",saved:"#78a9ff"}[n.state];
        const dotGeo=new T.SphereGeometry(core?2:1.65,12,8),dotMat=new T.MeshBasicMaterial({color:stateColor});
        const dot=new T.Mesh(dotGeo,dotMat);dot.position.set(radius*0.72,radius*0.74,radius*0.45);mesh.add(dot);
        const canvas=document.createElement("canvas");canvas.width=512;canvas.height=128;const ctx=canvas.getContext("2d");
        let texture:import("three").CanvasTexture|null=null;let spriteMat:import("three").SpriteMaterial|null=null;
        if(ctx){
          const text=n.name.length>28?n.name.slice(0,26)+"…":n.name;
          ctx.clearRect(0,0,512,128);ctx.fillStyle="rgba(8,14,29,.88)";ctx.beginPath();ctx.roundRect(12,14,488,94,25);ctx.fill();
          ctx.strokeStyle="rgba(157,181,240,.24)";ctx.lineWidth=2;ctx.stroke();ctx.fillStyle="#f5f7ff";ctx.font="600 31px system-ui";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(text,256,48,460);
          ctx.fillStyle="#a6b5d4";ctx.font="22px system-ui";ctx.fillText((n.count!==undefined?n.count+" records · ":"")+n.state,256,80,450);
          texture=new T.CanvasTexture(canvas);spriteMat=new T.SpriteMaterial({map:texture,transparent:true,depthWrite:false});const sprite=new T.Sprite(spriteMat);sprite.scale.set(core?58:worldNode?48:39,core?14.5:worldNode?12:9.75,1);sprite.position.set(0,-radius-8,0);mesh.add(sprite);
        }
        objects.set(n.id,{signature,mesh,dispose:()=>{sphere.dispose();material.dispose();shape?.dispose();shapeMat?.dispose();halo.dispose();rim.dispose();ringGeo.dispose();ringMat.dispose();dotGeo.dispose();dotMat.dispose();texture?.dispose();spriteMat?.dispose();}});
        return mesh;
      };
      instance=new module.default(mount,{controlType:"orbit"}) as unknown as GraphApi;
      const g=instance;api.current=g;
      if(window.innerWidth>700&&!window.matchMedia("(prefers-reduced-data: reduce)").matches){new T.TextureLoader().load("/dashboard-3d/art/backdrop-nebula.webp",texture=>{if(disposed||!instance){texture.dispose();return;}backdrop=texture;texture.colorSpace=T.SRGBColorSpace;g.scene().background=texture;g.scene().backgroundIntensity=.42;},undefined,()=>{});}
      g.backgroundColor("#080c17").showNavInfo(false).nodeId("id").nodeLabel(n=>SAFE(n.name+" · "+n.state)).nodeVal(n=>n.kind==="core"?10:n.kind==="world"?4:1)
        .nodeColor(n=>n.color).nodeThreeObject(createObject).linkColor(l=>l.kind==="relationship"?"#7999d1":"#394967").linkWidth(l=>l.kind==="relationship"?1.0:0.5).cooldownTicks(0)
        .onNodeHover(n=>{mount.style.cursor=n?"pointer":"grab";setHover(n?n.name+" · "+n.state:"");})
        .onNodeClick(n=>{if(n.id!==worldRef.current){viewPositions.current.set(worldRef.current,g.cameraPosition());enter.current(n.id);}});
      const paint=(s:NexusScene)=>{
        const currentWorld=worldRef.current,ids=new Set(s.nodes.map(n=>n.id));
        let positions=layouts.current.get(currentWorld);
        if(!positions){positions=new Map();layouts.current.set(currentWorld,positions);if(layouts.current.size>64){const oldest=layouts.current.keys().next().value;if(oldest&&oldest!==currentWorld)layouts.current.delete(oldest);}}
        for(const id of positions.keys())if(!ids.has(id))positions.delete(id);
        if(environmentWorld!==currentWorld){
          disposeEnvironment?.();environmentWorld=currentWorld;
          // Procedural environment from existing graph engine: no static render and no fake telemetry.
          const group=new T.Group(),tint=new T.Color(s.nodes[0]?.color??"#a78bfa");
          const grid=new T.GridHelper(440,22,0x263a5d,0x142034);grid.position.y=-160;group.add(grid);
          const ringGeo=new T.TorusGeometry(currentWorld==="nexus"?175:155,0.55,8,96),ringMat=new T.MeshBasicMaterial({color:tint,transparent:true,opacity:0.19});
          const rim1=new T.Mesh(ringGeo,ringMat);rim1.rotation.x=Math.PI/2;rim1.position.y=-158;group.add(rim1);
          const rim2=new T.Mesh(ringGeo,ringMat);rim2.rotation.x=Math.PI/2.7;rim2.rotation.y=Math.PI/4;group.add(rim2);
          const podiumGeo=new T.CylinderGeometry(29,37,4,48),podiumMat=new T.MeshPhongMaterial({color:0x15243e,emissive:tint,emissiveIntensity:.08,shininess:85});
          const podium=new T.Mesh(podiumGeo,podiumMat);podium.position.y=-30;group.add(podium);
          const podiumRingGeo=new T.TorusGeometry(28,0.7,8,56),podiumRingMat=new T.MeshBasicMaterial({color:tint,transparent:true,opacity:.75});
          const podiumRing=new T.Mesh(podiumRingGeo,podiumRingMat);podiumRing.position.y=-27.8;podiumRing.rotation.x=Math.PI/2;group.add(podiumRing);
          g.scene().add(group);
          disposeEnvironment=()=>{g.scene().remove(group);grid.geometry.dispose();for(const material of Array.isArray(grid.material)?grid.material:[grid.material])material.dispose();ringGeo.dispose();ringMat.dispose();podiumGeo.dispose();podiumMat.dispose();podiumRingGeo.dispose();podiumRingMat.dispose();};
        }
        g.graphData({nodes:layout(s,positions),links:s.links.map(l=>({...l}))});
        for(const [id,obj] of objects){if(!ids.has(id)){obj.dispose();objects.delete(id);}}
      };
      renderRef.current=paint;paint(latest.current);
      const resize=()=>g.width(Math.max(1,mount.clientWidth)).height(Math.max(1,mount.clientHeight));
      resize();observer=new ResizeObserver(resize);observer.observe(mount);
      const initial=viewPositions.current.get(worldRef.current)??{x:0,y:35,z:worldRef.current==="nexus"?330:280};
      g.cameraPosition(initial,{x:0,y:0,z:0},0);previous.current=worldRef.current;visibility();setStatus("ready");
    }).catch(()=>{if(!disposed){clean();setStatus("unavailable");}});
    return()=>{disposed=true;if(instance)viewPositions.current.set(worldRef.current,instance.cameraPosition());mount.removeEventListener("webglcontextlost",lost,true);document.removeEventListener("visibilitychange",visibility);clean();};
  },[retry,viewPositions]);
  useEffect(()=>{
    const g=api.current;if(!g||!renderRef.current)return;
    const changed=previous.current!==world;
    if(changed){const prior=previous.current;viewPositions.current.set(prior,g.cameraPosition());}
    renderRef.current(scene);
    if(changed){
      const target=viewPositions.current.get(world)??{x:0,y:25,z:world==="nexus"?330:280};
      g.cameraPosition(target,{x:0,y:0,z:0},window.matchMedia("(prefers-reduced-motion: reduce)").matches?0:550);previous.current=world;
    }
  },[scene,world,viewPositions]);
  const zoom=(scale:number)=>{const g=api.current;if(!g)return;const p=g.cameraPosition();const mag=Math.hypot(p.x,p.y,p.z)||1;const f=Math.max(45,Math.min(1200,mag*scale))/mag;g.cameraPosition({x:p.x*f,y:p.y*f,z:p.z*f},{x:0,y:0,z:0},window.matchMedia("(prefers-reduced-motion: reduce)").matches?0:180);};
  return <div className="nexus-scene">
    <div className="nexus-scene-top"><span className="nexus-kicker"><span className="nexus-live-dot"/> 3D COMMAND SPACE</span><span>Drag to orbit · pinch or scroll to zoom · tap to enter</span></div>
    <div ref={host} className={"nexus-canvas "+(!orbit?"nexus-orbit-off":"")} role="region" aria-label="360 degree interactive Command Nexus" data-testid="nexus-canvas"/>
    {status!=="ready"&&<div className="nexus-scene-message" role="status">{status==="loading"?"Opening 3D space…":"3D graphics unavailable. All worlds and controls remain accessible below."}{status==="unavailable"&&<button type="button" onClick={()=>setRetry(n=>n+1)}>Retry 3D</button>}</div>}
    <div className="nexus-scene-footer"><span aria-live="polite">{hover||"Select a world or record"}</span><div className="nexus-buttons"><button type="button" aria-label="Zoom in" disabled={status!=="ready"} onClick={()=>zoom(.8)}>+</button><button type="button" aria-label="Zoom out" disabled={status!=="ready"} onClick={()=>zoom(1.25)}>−</button><button type="button" aria-label="Reset camera" disabled={status!=="ready"} onClick={()=>api.current?.cameraPosition({x:0,y:35,z:330},{x:0,y:0,z:0},0)}>Reset</button><button type="button" aria-pressed={orbit} onClick={()=>setOrbit(v=>!v)}>{orbit?"Orbit on":"Orbit off"}</button></div></div>
  </div>;
}
