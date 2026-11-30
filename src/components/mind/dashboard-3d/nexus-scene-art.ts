import * as T from "three";
import type { NexusNode } from "@/lib/mind/dashboard/nexus-data";
import { NEXUS_STATE_COLORS } from "@/lib/mind/dashboard/nexus-visual-model";

const icons:Record<string,string[]> = {
 nexus:["M12 3v18 M12 6c-3-5-8-2-8 1-3 2-2 6 0 7-1 4 4 7 8 4 M12 6c3-5 8-2 8 1 3 2 2 6 0 7 1 4-4 7-8 4 M6 8l3 2v4 M18 8l-3 2v4 M6 16l3-2 M18 16l-3-2"],
 agents:["M8 6h8a4 4 0 0 1 4 4v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-7a4 4 0 0 1 4-4ZM12 2v4 M1 12h3 M20 12h3 M8 12h.1 M16 12h.1 M9 16h6"],
 models:["M12 2 2 8l10 6 10-6-10-6ZM2 12l10 6 10-6 M2 16l10 6 10-6"],
 connections:["M9 15l6-6 M7 17l-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0 M17 7l2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0"],
 knowledge:["M3 5h7l2 3h9v12H3Z M6 12h12 M6 15h8"],
 chat:["M3 4h18v13H9l-6 4Z M7 9h10 M7 12h6"],
 memory:["M4 6c0-4 16-4 16 0s-16 4-16 0ZM4 6v6c0 4 16 4 16 0V6 M4 12v6c0 4 16 4 16 0v-6"],
 automations:["M13 2 4 14h7l-1 8 10-13h-8Z"],
 build:["M8 6 2 12l6 6 M16 6l6 6-6 6 M14 3l-4 18"],
 voice:["M9 4a3 3 0 0 1 6 0v9a3 3 0 0 1-6 0Z M5 12v1a7 7 0 0 0 14 0v-1 M12 20v3 M8 23h8"],
 browser:["M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM2 12h20 M12 2c-6 6-6 14 0 20 M12 2c6 6 6 14 0 20"],
 intelligence:["M12 3 3 8l9 5 9-5Z M3 12l9 5 9-5 M3 16l9 5 9-5"],
 trading:["M5 3v18 M3 6h4v8H3Z M12 2v20 M10 10h4v8h-4Z M19 2v20 M17 5h4v8h-4Z"],
 media:["M3 4h18v16H3Z M7 8a2 2 0 1 0 4 0 2 2 0 0 0-4 0Z M3 18l6-6 4 4 3-3 5 5"],
 social:["M21 3 3 10l7 3 3 8Z M10 13 21 3"],
 finance:["M3 5h18v15H3Z M3 8h18 M15 12h7v5h-7Z"],
 infrastructure:["M3 3h18v8H3Z M3 13h18v8H3Z M7 7h.1 M7 17h.1 M12 7h6 M12 17h6"],
 activity:["M2 13h5l3-9 4 16 3-8h5"],
 controls:["M12 2 3 6v7c0 5 9 9 9 9s9-4 9-9V6Z M12 7v6 M12 17h.1"]
};
const hash=(s:string)=>{let h=2166136261;for(let i=0;i<s.length;i++)h=Math.imul(h^s.charCodeAt(i),16777619);return h>>>0;};
function rand(seed:number){let x=seed>>>0;return()=>{x^=x<<13;x^=x>>>17;x^=x<<5;return(x>>>0)/4294967296;};}
function canvasTexture(w:number,h:number,draw:(ctx:CanvasRenderingContext2D)=>void){
 const canvas=document.createElement("canvas");canvas.width=w;canvas.height=h;const ctx=canvas.getContext("2d");if(!ctx)throw Error("2D texture rendering unavailable");draw(ctx);const t=new T.CanvasTexture(canvas);t.colorSpace=T.SRGBColorSpace;return t;
}
function background(){
 return canvasTexture(1024,768,ctx=>{
  ctx.fillStyle="#050716";ctx.fillRect(0,0,1024,768);
  for(const [x,y,r,c] of [[510,340,460,"rgba(55,35,123,.44)"],[70,650,360,"rgba(19,44,104,.40)"],[970,95,320,"rgba(47,22,96,.29)"]] as const){const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,c);g.addColorStop(1,"rgba(5,7,22,0)");ctx.fillStyle=g;ctx.fillRect(0,0,1024,768);}
  const random=rand(91213);for(let i=0;i<380;i++){const x=random()*1024,y=random()*768,r=random()>.96?1.2:.45;ctx.fillStyle="rgba(170,193,255,"+(.12+random()*.42)+")";ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
 });
}
function glowTexture(){return canvasTexture(128,128,ctx=>{const g=ctx.createRadialGradient(64,64,2,64,64,64);g.addColorStop(0,"rgba(255,255,255,.70)");g.addColorStop(.42,"rgba(255,255,255,.22)");g.addColorStop(1,"rgba(255,255,255,0)");ctx.fillStyle=g;ctx.fillRect(0,0,128,128);});}
function iconTexture(key:string){return canvasTexture(128,128,ctx=>{ctx.translate(13,13);ctx.scale(4.25,4.25);ctx.lineWidth=1.6;ctx.lineJoin="round";ctx.lineCap="round";ctx.strokeStyle="#e5e9ff";ctx.shadowColor="#9a9eff";ctx.shadowBlur=4;for(const p of icons[key]??icons.nexus)ctx.stroke(new Path2D(p));});}
function disposeGroup(group:T.Object3D){group.traverse(o=>{if(o instanceof T.Mesh||o instanceof T.Line||o instanceof T.Points){o.geometry.dispose();const m=Array.isArray(o.material)?o.material:[o.material];m.forEach(v=>v.dispose());}else if(o instanceof T.Sprite)o.material.dispose();});}
const sphereVertex="varying vec3 vN; varying vec3 vV; varying vec3 vP; void main(){vec4 p=modelViewMatrix*vec4(position,1.0);vN=normalize(normalMatrix*normal);vV=normalize(-p.xyz);vP=normalize(position);gl_Position=projectionMatrix*p;}";
const sphereFragment=`uniform vec3 tint; uniform float isCore; varying vec3 vN; varying vec3 vV; varying vec3 vP;
void main(){
 float face=max(0.,dot(normalize(vN),normalize(vV)));
 float rim=pow(1.-face,2.8); float thin=pow(1.-face,8.);
 float sheen=pow(max(0.,dot(normalize(vN),normalize(vec3(-.55,.68,.72)))),12.);
 float bands=.5+.5*sin(13.*vP.y+4.*sin(8.*vP.x)+3.*vP.z);
 float lattice=pow(abs(sin(vP.x*12.)*sin(vP.y*13.)*sin(vP.z*11.)),5.)*isCore;
 vec3 base=vec3(.006,.009,.025)+tint*(.10+isCore*.045+bands*.018);
 vec3 col=base+tint*(rim*.86+thin*.85+lattice*.17)+vec3(.66,.75,1.)*sheen*.38;
 gl_FragColor=vec4(col,1.);
 #include <tonemapping_fragment>
 #include <colorspace_fragment>
}`;
function ring(radius:number,tube:number,color:T.ColorRepresentation,opacity=1){return new T.Mesh(new T.TorusGeometry(radius,tube,8,64),new T.MeshBasicMaterial({color,transparent:opacity<1,opacity,depthWrite:opacity===1}));}
function panelBox(w:number,h:number,d:number,color:T.ColorRepresentation){return new T.Mesh(new T.BoxGeometry(w,h,d),new T.MeshStandardMaterial({color,metalness:.65,roughness:.29,emissive:color,emissiveIntensity:.12}));}
function addStation(group:T.Group,key:string,r:number,color:T.Color){
 const stand=new T.Mesh(new T.CylinderGeometry(r*1.05,r*1.18,2.5,32),new T.MeshStandardMaterial({color:0x151a35,metalness:.77,roughness:.25,emissive:color,emissiveIntensity:.09}));
 stand.position.y=-r-3;group.add(stand);const edge=ring(r*1.08,.36,color,.85);edge.rotation.x=Math.PI/2;edge.position.y=-r-1.7;group.add(edge);
 // A different physical station silhouette for each subsystem; geometry is decorative, not telemetry.
 if(key==="memory"||key==="finance"){for(let i=0;i<3;i++){const c=new T.Mesh(new T.CylinderGeometry(r*.48,r*.48,1.8,20),new T.MeshStandardMaterial({color:0x242e54,metalness:.5,roughness:.35,emissive:color,emissiveIntensity:.2}));c.position.set(r*.72,-r+1+i*2.5,-r*.55);group.add(c);}}
 else if(key==="build"||key==="infrastructure"||key==="knowledge"){for(let i=0;i<3;i++){const b=panelBox(2.7,4+i*2,2.7,color);b.position.set(r*.72+i*2.5,-r+1+i,-r*.6);group.add(b);}}
 else if(key==="agents"){const head=panelBox(r*.45,r*.37,r*.38,color);head.position.set(r*.8,-r+2.5,-r*.5);group.add(head);const body=panelBox(r*.30,r*.34,r*.32,0x33405e);body.position.copy(head.position).add(new T.Vector3(0,-r*.32,0));group.add(body);}
 else if(key==="voice"||key==="activity"){for(let i=0;i<5;i++){const b=panelBox(1.1,2+Math.sin(i*1.6)*2+2,1.4,color);b.position.set(r*.58+i*1.5,-r+2,-r*.6);group.add(b);}}
}
export function createNexusArt(){
 const bg=background(),glow=glowTexture(),iconCache=new Map<string,T.Texture>();
 const glyph=(k:string)=>{const cached=iconCache.get(k);if(cached)return cached;const t=iconTexture(k);iconCache.set(k,t);return t;};
 function node(n:NexusNode,overview:boolean){
  const isCore=n.kind==="core",r=isCore?29:n.kind==="world"?13.2:10.3,color=new T.Color(n.kind==="record"?"#8e8de7":n.color),g=new T.Group();
  const shell=new T.Mesh(new T.SphereGeometry(r,36,24),new T.ShaderMaterial({uniforms:{tint:{value:color},isCore:{value:isCore?1:0}},vertexShader:sphereVertex,fragmentShader:sphereFragment}));g.add(shell);
  const halo=new T.Sprite(new T.SpriteMaterial({map:glow,color,transparent:true,opacity:isCore?.57:.32,blending:T.AdditiveBlending,depthWrite:false}));halo.scale.set(r*3.2,r*3.2,1);halo.position.z=-.7;g.add(halo);
  const icon=new T.Sprite(new T.SpriteMaterial({map:glyph(n.world),transparent:true,depthTest:false,depthWrite:false}));icon.scale.set(r*(isCore?1.08:1.22),r*(isCore?1.08:1.22),1);icon.position.y=isCore?2:0;icon.renderOrder=5;g.add(icon);
  const accent=ring(r*1.055,isCore?.5:.24,color,.92);accent.rotation.y=.13;accent.rotation.z=.22;g.add(accent);
  if(isCore){for(let i=0;i<2;i++){const orbit=ring(r*(1.23+i*.18),.22,color,.33);orbit.rotation.set(.7+i*.7,.3+i*.9,i*.4);g.add(orbit);}}
  if(n.kind!=="core"||n.world!=="nexus"){const state=new T.Mesh(new T.SphereGeometry(isCore?2.7:2.15,12,8),new T.MeshBasicMaterial({color:NEXUS_STATE_COLORS[n.state]}));state.position.set(r*.73,r*.77,r*.36);g.add(state);}
  if(!overview)addStation(g,n.world,r,color);
  return {mesh:g,radius:r,dispose:()=>disposeGroup(g)};
 }
 function environment(world:string,root:NexusNode,radius:number){
  const group=new T.Group(),tint=new T.Color(root.color);const overview=world==="nexus";
  if(overview){
   for(const factor of [.8,1.12,1.47]){const orbit=ring(radius*factor,.18,0x565195,.32);orbit.scale.y=.82;orbit.position.z=-15;group.add(orbit);}
   const points: number[]=[];const random=rand(913);for(let i=0;i<140;i++){const a=random()*Math.PI*2,r=100+random()*100;points.push(Math.cos(a)*r,Math.sin(a)*r*.84,-20-random()*35);}
   const geo=new T.BufferGeometry();geo.setAttribute("position",new T.Float32BufferAttribute(points,3));group.add(new T.Points(geo,new T.PointsMaterial({color:0x6978d3,size:.55,transparent:true,opacity:.55,depthWrite:false})));
  }else{
   const floor=new T.Mesh(new T.CircleGeometry(radius*1.34,72),new T.MeshStandardMaterial({color:0x111629,metalness:.70,roughness:.34,transparent:true,opacity:.75}));floor.rotation.x=-Math.PI/2;floor.position.y=-radius*.83;group.add(floor);
   for(let i=0;i<4;i++){const rr=ring(radius*(.37+i*.28),i===3?.65:.25,tint,i===3?.55:.20);rr.rotation.x=Math.PI/2;rr.position.y=-radius*.83+.5;group.add(rr);}
   // Rear chamber arch and low-profile infrastructure pillars.
   for(let i=0;i<2;i++){const arch=ring(radius*(1.02+i*.07),.7,tint,i===0?.40:.16);arch.position.z=-radius*.54;arch.scale.y=.83;group.add(arch);}
   const random=rand(hash(world));for(let i=0;i<7;i++){const x=(i-3)*radius*.31,h=radius*(.16+random()*.21);const column=panelBox(radius*.045,h,radius*.045,0x252b4c);column.position.set(x,-radius*.83+h/2,-radius*.77);group.add(column);const led=panelBox(radius*.05,1.4,radius*.05,tint);led.position.copy(column.position).add(new T.Vector3(0,h/2,0));group.add(led);}
  }
  const light=new T.PointLight(tint,1400,600,1.8);light.position.set(-55,65,100);group.add(light);const fill=new T.AmbientLight(0x9cabff,1.25);group.add(fill);
  return {group,dispose:()=>disposeGroup(group)};
 }
 return {background:bg,node,environment,dispose:()=>{bg.dispose();glow.dispose();for(const t of iconCache.values())t.dispose();iconCache.clear();}};
}
