import * as T from "three";
import collarMesh from "./nexus-station-collar.json";
import type { NexusNode } from "@/lib/mind/dashboard/nexus-data";
import { NEXUS_STATE_COLORS,nexusNodeRadius } from "@/lib/mind/dashboard/nexus-visual-model";
import { cosmosNearPointColor,cosmosNearPointRadius,QUIET_COSMOS_STYLE } from "./spatial-graph/cosmos-reference-style";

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
 return canvasTexture(1536,1024,ctx=>{
  const w=1536,h=1024;ctx.fillStyle="#02040d";ctx.fillRect(0,0,w,h);
  const random=rand(91213);
  // Deep volumetric nebula wash (indigo core + cool cyan horizon + soft sapphire flanks).
  for(const [x,y,r,c] of [[780,470,540,"rgba(82,46,192,.44)"],[160,780,500,"rgba(18,96,178,.36)"],[1360,180,460,"rgba(98,44,178,.34)"],[1260,910,390,"rgba(14,116,144,.28)"],[768,120,420,"rgba(56,189,248,.11)"]] as const){
   const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,c);g.addColorStop(.42,c.replace(/\.\d+\)/,".12)"));g.addColorStop(1,"rgba(2,4,13,0)");ctx.fillStyle=g;ctx.fillRect(0,0,w,h);
  }
  // Faint architectural astrolabe coordinate arcs for aerospace depth.
  ctx.save();
  ctx.strokeStyle="rgba(125,162,255,.048)";ctx.lineWidth=1;
  for(const rad of [210,335,470,610]){ctx.beginPath();ctx.ellipse(w*.5,h*.5,rad*1.28,rad*.82,0,0,Math.PI*2);ctx.stroke();}
  for(let a=0;a<12;a++){const ang=a*Math.PI/6;ctx.beginPath();ctx.moveTo(w*.5+Math.cos(ang)*260,h*.5+Math.sin(ang)*168);ctx.lineTo(w*.5+Math.cos(ang)*780,h*.5+Math.sin(ang)*500);ctx.stroke();}
  ctx.restore();
  ctx.save();ctx.globalCompositeOperation="screen";
  for(let i=0;i<165;i++){
   const t=i/164,x=t*w,y=h*.84-t*h*.70+Math.sin(t*9)*84+(random()-.5)*112,r=24+random()*155;
   const g=ctx.createRadialGradient(x,y,0,x,y,r);const tone=random();
   g.addColorStop(0,tone>.64?"rgba(46,138,233,.048)":tone>.30?"rgba(125,66,237,.052)":"rgba(56,189,248,.032)");g.addColorStop(.55,tone>.64?"rgba(32,58,150,.025)":"rgba(89,42,179,.028)");g.addColorStop(1,"rgba(0,0,0,0)");ctx.fillStyle=g;ctx.fillRect(x-r,y-r,r*2,r*2);
  }
  for(let i=0;i<1280;i++){const x=random()*w,y=random()*h,r=random()>.978?1.7:.3+random()*.52;const hue=random();ctx.fillStyle=(hue>.9?"rgba(255,226,180,":hue>.45?"rgba(186,230,253,":"rgba(199,210,254,")+(.12+random()*.55)+")";ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();if(r>1.45){ctx.strokeStyle="rgba(186,230,253,.24)";ctx.beginPath();ctx.moveTo(x-5,y);ctx.lineTo(x+5,y);ctx.moveTo(x,y-5);ctx.lineTo(x,y+5);ctx.stroke();}}
  ctx.restore();
  const vignette=ctx.createRadialGradient(w*.5,h*.49,Math.min(w,h)*.24,w*.5,h*.49,w*.68);vignette.addColorStop(0,"rgba(0,0,0,0)");vignette.addColorStop(1,"rgba(1,2,9,.78)");ctx.fillStyle=vignette;ctx.fillRect(0,0,w,h);
 });
}
function glowTexture(){return canvasTexture(128,128,ctx=>{const g=ctx.createRadialGradient(64,64,2,64,64,64);g.addColorStop(0,"rgba(255,255,255,.70)");g.addColorStop(.42,"rgba(255,255,255,.22)");g.addColorStop(1,"rgba(255,255,255,0)");ctx.fillStyle=g;ctx.fillRect(0,0,128,128);});}
function polarDeckTexture(hexColor:string){
 return canvasTexture(512,512,ctx=>{
  const cx=256,cy=256;
  const base=ctx.createRadialGradient(cx,cy,18,cx,cy,252);
  base.addColorStop(0,"rgba(30,44,86,0.92)");base.addColorStop(.45,"rgba(15,24,48,0.95)");base.addColorStop(.82,"rgba(10,16,34,0.98)");base.addColorStop(1,"rgba(6,10,22,1)");
  ctx.fillStyle=base;ctx.fillRect(0,0,512,512);
  ctx.strokeStyle=hexColor;
  for(const [r,alpha,dash] of [[60,.34,[]],[112,.22,[4,6]],[168,.28,[]],[216,.18,[2,8]],[242,.48,[]]] as const){
   ctx.save();ctx.globalAlpha=alpha;ctx.setLineDash(dash);ctx.lineWidth=r===242?2:1;ctx.beginPath();ctx.arc(cx,cy,r,0,Math.PI*2);ctx.stroke();ctx.restore();
  }
  ctx.save();ctx.globalAlpha=.14;ctx.lineWidth=1;
  for(let i=0;i<12;i++){const a=i*Math.PI/6;ctx.beginPath();ctx.moveTo(cx+Math.cos(a)*34,cy+Math.sin(a)*34);ctx.lineTo(cx+Math.cos(a)*242,cy+Math.sin(a)*242);ctx.stroke();}
  ctx.restore();
  ctx.save();ctx.fillStyle="rgba(186,230,253,0.52)";ctx.font="600 11px ui-monospace, monospace";ctx.textAlign="center";ctx.textBaseline="middle";
  for(const [deg,x,y] of [["0°",cx,26],["90°",486,cy],["180°",cx,486],["270°",26,cy]] as const){ctx.fillText(deg,x,y);}
  ctx.restore();
 });
}
function iconTexture(key:string){return canvasTexture(128,128,ctx=>{ctx.translate(13,13);ctx.scale(4.25,4.25);ctx.lineWidth=1.6;ctx.lineJoin="round";ctx.lineCap="round";ctx.strokeStyle="#e5e9ff";ctx.shadowColor="#9a9eff";ctx.shadowBlur=4;for(const p of icons[key]??icons.nexus)ctx.stroke(new Path2D(p));});}
function disposeGroup(group:T.Object3D){group.traverse(o=>{if(o instanceof T.Mesh||o instanceof T.Line||o instanceof T.Points){o.geometry.dispose();const m=Array.isArray(o.material)?o.material:[o.material];m.forEach(v=>{const map=(v as T.MeshStandardMaterial).map;if(map)map.dispose();v.dispose();});}else if(o instanceof T.Sprite)o.material.dispose();});}
const sphereVertex="varying vec3 vN; varying vec3 vV; varying vec3 vP; void main(){vec4 p=modelViewMatrix*vec4(position,1.0);vN=normalize(normalMatrix*normal);vV=normalize(-p.xyz);vP=normalize(position);gl_Position=projectionMatrix*p;}";
const sphereFragment=`uniform vec3 tint; uniform float isCore; varying vec3 vN; varying vec3 vV; varying vec3 vP;
void main(){
 float face=max(0.,dot(normalize(vN),normalize(vV)));
 float rim=pow(1.-face,2.15); float thin=pow(1.-face,8.);
 float sheen=pow(max(0.,dot(normalize(vN),normalize(vec3(-.55,.68,.72)))),12.);
 float bands=.5+.5*sin(13.*vP.y+4.*sin(8.*vP.x)+3.*vP.z);
 float lattice=pow(abs(sin(vP.x*12.)*sin(vP.y*13.)*sin(vP.z*11.)),5.)*isCore;
 vec3 base=vec3(.003,.005,.020)+tint*(.045+isCore*.055+bands*.026);
 float cloud=.5+.5*sin(vP.x*18.+sin(vP.y*13.)*2.1+cos(vP.z*11.)*2.3);
 float speck=pow(abs(sin(vP.x*83.)*sin(vP.y*79.)*sin(vP.z*89.)),18.);
 vec3 col=base+tint*(rim*1.15+thin*.91+lattice*.23+cloud*.10*isCore)+vec3(.73,.80,1.)*(sheen*.47+speck*.42*isCore);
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
/** Actual Blender 5.0.1 exported mesh; exact asset provenance is covered by a hash test. */
function blenderCollar(radius:number,tint:T.Color){
 const geometry=new T.BufferGeometry();geometry.setAttribute("position",new T.Float32BufferAttribute(collarMesh.positions,3));geometry.setIndex(collarMesh.indices);geometry.computeVertexNormals();
 const mesh=new T.Mesh(geometry,new T.MeshStandardMaterial({color:0x323654,metalness:.70,roughness:.28,emissive:tint,emissiveIntensity:.26,side:T.DoubleSide}));mesh.scale.setScalar(radius);return mesh;
}
/** Subsystem architecture is decorative; only the status lamps and receipt links carry evidence. */
function studioModel(key:string,r:number,tint:T.Color,g:T.Group){
 const metal=0x232d53,dark=0x0d152d;
 const box=(w:number,h:number,d:number,x:number,y:number,z:number,color:T.ColorRepresentation=metal)=>{const b=panelBox(w,h,d,color);b.position.set(x,y,z);g.add(b);return b;};
 const glow=(w:number,h:number,d:number,x:number,y:number,z:number)=>{const b=new T.Mesh(new T.BoxGeometry(w,h,d),new T.MeshBasicMaterial({color:tint}));b.position.set(x,y,z);g.add(b);return b;};
 const cylinder=(top:number,bottom:number,h:number,x:number,y:number,z:number,color:T.ColorRepresentation=metal)=>{const c=new T.Mesh(new T.CylinderGeometry(top,bottom,h,24),new T.MeshStandardMaterial({color,metalness:.65,roughness:.30,emissive:tint,emissiveIntensity:.06}));c.position.set(x,y,z);g.add(c);return c;};
 const disk=(radius:number,y:number,opacity=.8)=>{const rr=ring(radius,.22,tint,opacity);rr.rotation.x=Math.PI/2;rr.position.y=y;g.add(rr);};
 const stationY=-r*.80;
 cylinder(r*1.06,r*1.18,r*.18,0,stationY,0,dark);
 const collar=blenderCollar(r*1.13,tint);collar.position.y=stationY+r*.15;g.add(collar);
 disk(r*1.02,stationY+r*.10,.9);disk(r*1.23,stationY-r*.06,.26);
 if(key==="agents"){
   const torso=new T.Mesh(new T.CapsuleGeometry(r*.30,r*.46,5,20),new T.MeshStandardMaterial({color:metal,metalness:.76,roughness:.26,emissive:tint,emissiveIntensity:.09}));torso.position.y=-r*.08;g.add(torso);
   box(r*.72,r*.45,r*.56,0,r*.53,0,0x343d6c);box(r*.57,r*.26,r*.05,0,r*.54,r*.29,dark);
   glow(r*.14,r*.07,.5,-r*.15,r*.55,r*.32);glow(r*.14,r*.07,.5,r*.15,r*.55,r*.32);
   for(const sign of [-1,1]){const arm=new T.Mesh(new T.CapsuleGeometry(r*.105,r*.37,4,12),new T.MeshStandardMaterial({color:metal,metalness:.72,roughness:.33,emissive:tint,emissiveIntensity:.12}));arm.position.set(sign*r*.48,-r*.04,0);arm.rotation.z=sign*.19;g.add(arm);box(r*.16,r*.25,r*.20,sign*r*.18,-r*.57,0);}
   glow(r*.19,r*.08,r*.02,0,-r*.07,r*.31);
 }else if(key==="infrastructure"||key==="build"){
   const w=r*.84;for(let i=0;i<3;i++){const y=-r*.44+i*r*.36;box(w,r*.30,r*.62,0,y,0,0x202b4b);box(w*.86,r*.19,.5,0,y,r*.32,dark);for(let j=0;j<4;j++)glow(r*.065,r*.055,.4,-r*.30+j*r*.18,y,r*.35);}
   if(key==="build"){const display=box(r*1.18,r*.73,r*.05,0,r*.52,-r*.28,0x192642);display.rotation.x=-.14;glow(r*.79,r*.05,.4,0,r*.70,-r*.23);}
 }else if(key==="knowledge"||key==="memory"){
   if(key==="memory"){for(let i=0;i<4;i++){cylinder(r*.55,r*.55,r*.21,0,-r*.50+i*r*.30,0,0x233459);disk(r*.56,-r*.40+i*r*.30,.70);}}
   else {for(let i=0;i<4;i++){const h=r*(.95-i*.09);const slab=box(r*.18,h,r*.62,(i-1.5)*r*.25,stationY+h/2+r*.1,0,0x2f3b65);slab.rotation.z=(i-1.5)*.035;glow(r*.11,r*.10,.4,(i-1.5)*r*.25,stationY+h*.72,r*.33);}}
 }else if(key==="voice"){
   const capsule=new T.Mesh(new T.CapsuleGeometry(r*.27,r*.43,5,20),new T.MeshStandardMaterial({color:0x31365e,metalness:.65,roughness:.28,emissive:tint,emissiveIntensity:.11}));capsule.position.y=r*.26;g.add(capsule);
   cylinder(r*.06,r*.08,r*.68,0,-r*.28,0);for(let i=0;i<4;i++)disk(r*(.27+i*.13),-r*.51+i*r*.21,.19);
 }else if(key==="connections"||key==="automations"||key==="models"){
   const rr=ring(r*.58,r*.095,tint,.8);rr.position.y=r*.14;g.add(rr);
   for(let i=0;i<8;i++){const a=i*Math.PI/4;box(r*.19,r*.18,r*.20,Math.cos(a)*r*.64,r*.14+Math.sin(a)*r*.64,0,metal);}
   cylinder(r*.10,r*.14,r*.68,0,-r*.34,0);disk(r*.72,-r*.43,.36);
 }else if(key==="trading"){
   for(let i=0;i<4;i++){const h=r*(.25+i*.17),x=(i-1.5)*r*.25;box(r*.14,h,r*.25,x,-r*.57+h/2,0,0x263e58);glow(r*.16,r*.04,r*.26,x,-r*.57+h,0);}
   const frame=ring(r*.71,.028*r,tint,.53);frame.position.z=-r*.15;g.add(frame);
 }else if(key==="finance"){
   box(r*.92,r*.92,r*.64,0,-r*.06,0,0x2d3757);box(r*.71,r*.70,.6,0,-r*.06,r*.34,dark);
   const lock=ring(r*.25,r*.045,tint,.95);lock.position.set(0,-r*.05,r*.37);g.add(lock);glow(r*.07,r*.31,.5,0,-r*.05,r*.40);
 }else if(key==="controls"){
   const shape=new T.Shape();shape.moveTo(0,r*.70);shape.lineTo(r*.56,r*.43);shape.lineTo(r*.45,-r*.30);shape.quadraticCurveTo(0,-r*.78,-r*.45,-r*.30);shape.lineTo(-r*.56,r*.43);shape.closePath();
   const shield=new T.Mesh(new T.ExtrudeGeometry(shape,{depth:r*.12,bevelEnabled:true,bevelSegments:1,steps:1,bevelSize:r*.04,bevelThickness:r*.04}),new T.MeshStandardMaterial({color:0x374064,metalness:.69,roughness:.32,emissive:tint,emissiveIntensity:.12}));g.add(shield);
 }else if(key==="intelligence"){
   for(let i=0;i<3;i++){const rr=ring(r*(.31+i*.13),r*.035,tint,.65);rr.rotation.set(i*.62,i*.83,i*.35);rr.position.y=r*.16;g.add(rr);}
   const crystal=new T.Mesh(new T.IcosahedronGeometry(r*.30,0),new T.MeshStandardMaterial({color:tint,metalness:.4,roughness:.25,emissive:tint,emissiveIntensity:.4}));crystal.position.y=r*.15;g.add(crystal);cylinder(r*.12,r*.22,r*.57,0,-r*.40,0);
 }else if(key==="browser"){
   const globe=new T.Mesh(new T.SphereGeometry(r*.52,20,12),new T.MeshBasicMaterial({color:tint,wireframe:true,transparent:true,opacity:.40}));globe.position.y=r*.10;g.add(globe);
   const rr=ring(r*.62,r*.04,tint,.85);rr.rotation.x=.6;rr.position.y=r*.10;g.add(rr);cylinder(r*.10,r*.19,r*.64,0,-r*.38,0);
 }else if(key==="social"){
   for(let i=0;i<3;i++){const a=i*Math.PI*2/3;const beam=panelBox(r*.13,r*.73,r*.13,metal);beam.position.set(Math.cos(a)*r*.32,-r*.12,Math.sin(a)*r*.32);g.add(beam);const lamp=new T.Mesh(new T.SphereGeometry(r*.15,12,8),new T.MeshBasicMaterial({color:tint}));lamp.position.copy(beam.position).add(new T.Vector3(0,r*.41,0));g.add(lamp);}
   disk(r*.52,r*.22,.6);
 }else{
   // Conversation, media and activity consoles.
   box(r*.13,r*.68,r*.18,0,-r*.37,0,metal);box(r*1.27,r*.83,r*.13,0,r*.12,0,metal);box(r*1.14,r*.70,.3,0,r*.12,r*.08,dark);
   glow(r*1.02,r*.042,.4,0,-r*.22,r*.10);glow(r*.68,r*.026,.3,0,r*.41,r*.10);
   if(key==="media"){const lens=ring(r*.23,r*.045,tint,.9);lens.position.set(0,r*.12,r*.12);g.add(lens);}
 }
}
const symbolFor=(n:NexusNode)=>n.id.startsWith("run:")?"activity":n.id.startsWith("schedule:")?"automations":n.id.startsWith("file:")?"knowledge":n.id.startsWith("pc-job:")?"build":n.id.startsWith("managed-browser:")?"browser":n.id.startsWith("usage:")?"models":n.world;

/** Original sculpted A emblem, facing the initial camera; all pieces are actual meshes.
 * The geometry is procedural Three.js, not claimed as a new Blender export.
 */
function addCommandEmblem(g:T.Group,r:number){
 const shape=(points:readonly [number,number][],color:T.ColorRepresentation,depth:number)=>{
  const outline=new T.Shape();points.forEach(([x,y],i)=>i?outline.lineTo(x*r,y*r):outline.moveTo(x*r,y*r));outline.closePath();
  const geometry=new T.ExtrudeGeometry(outline,{depth:r*depth,bevelEnabled:true,bevelThickness:r*.018,bevelSize:r*.014,bevelSegments:2,steps:1,curveSegments:8});
  const mesh=new T.Mesh(geometry,new T.MeshStandardMaterial({color,metalness:.65,roughness:.29,emissive:color,emissiveIntensity:.16}));mesh.position.z=r*1.015;g.add(mesh);return mesh;
 };
 shape([[-.59,-.42],[-.09,.57],[.03,.31],[-.27,-.25]],0xc9d1e6,.075);
 shape([[.02,.62],[.64,-.42],[.30,-.23],[-.015,.29]],0xd7b778,.075);
 shape([[-.30,-.16],[.05,.06],[.35,-.19],[.16,-.15],[.025,-.06],[-.17,-.21]],0xb7a4f3,.065);
}
function overviewPlatform(g:T.Group,r:number,tint:T.Color,core:boolean){
 const platform=new T.Group();platform.position.z=-r*.54;platform.rotation.x=Math.PI/2;
 const metal=new T.MeshStandardMaterial({color:0x10182d,metalness:.74,roughness:.31,emissive:0x161c3a,emissiveIntensity:.24});
 const disk=new T.Mesh(new T.CylinderGeometry(r*(core?1.24:1.08),r*(core?1.35:1.19),r*.16,core?64:32),metal);platform.add(disk);
 const collar=blenderCollar(r*(core?1.29:1.13),tint);collar.position.y=r*.12;platform.add(collar);
 for(const scale of [1.04,1.24]){const rail=ring(r*scale,r*.014,tint,core?.77:.60);rail.rotation.x=Math.PI/2;rail.position.y=r*.10;platform.add(rail);}
 const sections=core?12:6;
 for(let i=0;i<sections;i++){const a=i*Math.PI*2/sections;const strip=panelBox(r*.15,r*.10,r*.08,i%3===0?0xb8a07b:0x4c5682);strip.position.set(Math.cos(a)*r*1.19,r*.12,Math.sin(a)*r*1.19);strip.rotation.y=-a;platform.add(strip);}
 g.add(platform);
}


/** Overview stations are original physical 3D models, reusing the imported Blender collar.
 * Their decorative geometry represents the subsystem type; only evidence lamps are operational state.
 */
function overviewStation(n:NexusNode,g:T.Group,r:number,tint:T.Color,glow:T.Texture,glyph:T.Texture){
 const hit=new T.Mesh(new T.SphereGeometry(r,12,10),new T.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false}));g.add(hit);
 const platform=new T.Group();platform.rotation.x=.29;platform.position.y=-r*.06;
 studioModel(n.world,r*.86,tint,platform);
 // Illuminated structural trim and an outer metallic docking skirt.
 const skirt=new T.Mesh(new T.CylinderGeometry(r*.94,r*1.08,r*.11,36),new T.MeshStandardMaterial({color:0x26334d,metalness:.78,roughness:.32,emissive:tint,emissiveIntensity:.18}));
 skirt.position.y=-r*.82;platform.add(skirt);
 const band=ring(r*.98,.25,tint,.96);band.rotation.x=Math.PI/2;band.position.y=-r*.75;platform.add(band);
 for(let i=0;i<6;i++){const a=i*Math.PI/3;const tile=panelBox(r*.15,r*.10,r*.07,i%2===0?0xc7aa73:0x67758b);tile.position.set(Math.cos(a)*r*.96,-r*.77,Math.sin(a)*r*.96);tile.rotation.y=-a;platform.add(tile);}
 g.add(platform);
 const halo=new T.Sprite(new T.SpriteMaterial({map:glow,color:tint,transparent:true,opacity:.35,blending:T.AdditiveBlending,depthWrite:false}));halo.scale.set(r*3.0,r*3.0,1);halo.position.z=-r*.80;g.add(halo);
 const badge=new T.Sprite(new T.SpriteMaterial({map:glyph,transparent:true,depthWrite:false,depthTest:false}));badge.scale.set(r*.54,r*.54,1);badge.position.set(r*.68,r*.78,0);badge.renderOrder=4;g.add(badge);
 const state=new T.Mesh(new T.SphereGeometry(r*.13,12,8),new T.MeshBasicMaterial({color:NEXUS_STATE_COLORS[n.state]}));state.position.set(-r*.76,r*.68,r*.25);g.add(state);
}

export function createNexusArt(){
 const bg=background(),glow=glowTexture(),iconCache=new Map<string,T.Texture>();
 const glyph=(k:string)=>{const cached=iconCache.get(k);if(cached)return cached;const t=iconTexture(k);iconCache.set(k,t);return t;};
 function node(n:NexusNode,overview:boolean,quietSpatial=false){
  const isCore=n.kind==="core",r=nexusNodeRadius(n),color=new T.Color(n.color),g=new T.Group();
  if(overview&&quietSpatial){
   // Keep the real raycast volume while replacing the large rendered station
   // with a small luminous anchor, matching the reference's quiet root field.
   const hit=new T.Mesh(new T.SphereGeometry(r,12,10),new T.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false}));g.add(hit);
   const dotRadius=n.preview?QUIET_COSMOS_STYLE.previewRadius:isCore?QUIET_COSMOS_STYLE.coreRadius:QUIET_COSMOS_STYLE.nodeRadius;
   const dotColor=isCore?new T.Color("#dbe6ff"):color.clone().lerp(new T.Color("#edf2ff"),.20);
   const dot=new T.Mesh(new T.SphereGeometry(dotRadius,12,8),new T.MeshBasicMaterial({color:dotColor,transparent:true,opacity:isCore?QUIET_COSMOS_STYLE.coreOpacity:QUIET_COSMOS_STYLE.nodeOpacity,depthWrite:false}));g.add(dot);
   const halo=new T.Sprite(new T.SpriteMaterial({map:glow,color:dotColor,transparent:true,opacity:isCore?QUIET_COSMOS_STYLE.coreHaloOpacity:QUIET_COSMOS_STYLE.nodeHaloOpacity,blending:T.AdditiveBlending,depthWrite:false}));
   const haloSize=isCore?QUIET_COSMOS_STYLE.coreHaloScale:r*QUIET_COSMOS_STYLE.nodeHaloScale;halo.scale.set(haloSize,haloSize,1);halo.position.z=-Math.max(1,dotRadius*.25);g.add(halo);
   return {mesh:g,radius:r,dispose:()=>disposeGroup(g)};
  }
  if(n.preview){const shell=new T.Mesh(new T.SphereGeometry(r,20,14),new T.MeshBasicMaterial({color:NEXUS_STATE_COLORS[n.state]}));g.add(shell);const bloom=new T.Sprite(new T.SpriteMaterial({map:glow,color,transparent:true,opacity:.36,blending:T.AdditiveBlending,depthWrite:false}));bloom.scale.set(r*4,r*4,1);g.add(bloom);return {mesh:g,radius:r,dispose:()=>disposeGroup(g)};}
  if(!overview){
   // The first mesh is the actual raycast hit volume, not a visible placeholder.
   const hit=new T.Mesh(new T.SphereGeometry(r,12,10),new T.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false}));g.add(hit);
   const key=symbolFor(n);studioModel(key,r,color,g);
   const badge=new T.Sprite(new T.SpriteMaterial({map:glyph(key),transparent:true,depthWrite:false,depthTest:false}));badge.scale.set(r*.50,r*.50,1);badge.position.set(r*.61,r*.72,0);badge.renderOrder=4;g.add(badge);
   const state=new T.Mesh(new T.SphereGeometry(Math.max(1.4,r*.085),12,8),new T.MeshBasicMaterial({color:NEXUS_STATE_COLORS[n.state]}));state.position.set(-r*.64,r*.68,r*.22);g.add(state);
   const halo=new T.Sprite(new T.SpriteMaterial({map:glow,color,transparent:true,opacity:isCore?.48:.24,blending:T.AdditiveBlending,depthWrite:false}));halo.scale.set(r*2.9,r*2.9,1);halo.position.z=-r*.35;g.add(halo);
   return {mesh:g,radius:r,dispose:()=>disposeGroup(g)};
  }
  if(overview&&!isCore){overviewStation(n,g,r,color,glow,glyph(symbolFor(n)));return {mesh:g,radius:r,dispose:()=>disposeGroup(g)};}
  const shell=new T.Mesh(new T.SphereGeometry(r,36,24),new T.ShaderMaterial({uniforms:{tint:{value:color},isCore:{value:isCore?1:0}},vertexShader:sphereVertex,fragmentShader:sphereFragment}));g.add(shell);
  const halo=new T.Sprite(new T.SpriteMaterial({map:glow,color,transparent:true,opacity:isCore?.52:.30,blending:T.AdditiveBlending,depthWrite:false}));halo.scale.set(r*3.2,r*3.2,1);halo.position.z=-.7;g.add(halo);
  overviewPlatform(g,r,color,isCore);
  if(isCore)addCommandEmblem(g,r);else{const icon=new T.Sprite(new T.SpriteMaterial({map:glyph(symbolFor(n)),transparent:true,depthTest:false,depthWrite:false}));icon.scale.set(r*1.05,r*1.05,1);icon.renderOrder=5;g.add(icon);}
  const accent=ring(r*1.055,isCore?.5:.24,color,.92);accent.rotation.y=.13;accent.rotation.z=.22;g.add(accent);
  if(isCore){const base=new T.Group();base.position.set(0,-r*.71,-r*.27);base.rotation.x=.34;const deck=new T.Mesh(new T.CylinderGeometry(r*1.08,r*1.22,r*.20,48),new T.MeshStandardMaterial({color:0x202b47,metalness:.84,roughness:.24,emissive:0x353062,emissiveIntensity:.34}));base.add(deck);const trim=blenderCollar(r*1.13,color);trim.position.y=r*.12;base.add(trim);for(let i=0;i<16;i++){const a=i*Math.PI/8;const block=panelBox(r*.14,r*.085,r*.055,i%2===0?0xe7c888:0x7dd3fc);block.position.set(Math.cos(a)*r*1.1,r*.05,Math.sin(a)*r*1.1);block.rotation.y=-a;base.add(block);}g.add(base);const luminous=ring(r*1.02,.78,0xc4b5fd,.96);luminous.rotation.y=.08;g.add(luminous);const cyanArc=ring(r*1.14,.32,0x67e8f9,.65);cyanArc.rotation.set(1.05,.25,.42);g.add(cyanArc);const goldArc=ring(r*1.32,.24,0xf5d491,.44);goldArc.rotation.set(-.58,.78,-.35);g.add(goldArc);const collar=blenderCollar(r*1.22,color);collar.rotation.x=Math.PI/2;collar.rotation.z=.23;g.add(collar);for(let i=0;i<2;i++){const orbit=ring(r*(1.26+i*.22),.20,color,.36);orbit.rotation.set(.7+i*.7,.3+i*.9,i*.4);g.add(orbit);}}
  if(n.kind!=="core"||n.world!=="nexus"){const state=new T.Mesh(new T.SphereGeometry(isCore?2.7:2.15,12,8),new T.MeshBasicMaterial({color:NEXUS_STATE_COLORS[n.state]}));state.position.set(r*.73,r*.77,r*.36);g.add(state);}
  if(!overview)addStation(g,n.world,r,color);
  return {mesh:g,radius:r,dispose:()=>disposeGroup(g)};
 }
 function environment(world:string,root:NexusNode,radius:number,quietSpatial=false){
  const group=new T.Group(),tint=new T.Color(root.color);const overview=world==="nexus";
  if(overview){
   const orbitScale=quietSpatial?QUIET_COSMOS_STYLE.orbitOpacityScale:1;
   const orbitWidth=quietSpatial?QUIET_COSMOS_STYLE.orbitTubeRadius:.22;
   for(const [factor,opacity,col] of [[.74,.38,0x67e8f9],[1.06,.34,0x818cf8],[1.42,.26,0x6366f1],[1.72,.14,0x38bdf8]] as const){const orbit=ring(radius*factor,orbitWidth,col,opacity*orbitScale);orbit.scale.y=.82;orbit.position.z=-16;group.add(orbit);}
   // Fine radial calibration ticks around the outer orbital plane + cardinal azimuth beams.
   const calibrationScale=quietSpatial?QUIET_COSMOS_STYLE.calibrationOpacityScale:1;
   for(let i=0;i<24;i++){const a=i*Math.PI/12,rIn=radius*1.40,rOut=radius*(i%6===0?1.56:i%3===0?1.49:1.45);const tickGeo=new T.BufferGeometry().setFromPoints([new T.Vector3(Math.cos(a)*rIn,Math.sin(a)*rIn*.82,-16),new T.Vector3(Math.cos(a)*rOut,Math.sin(a)*rOut*.82,-16)]);group.add(new T.Line(tickGeo,new T.LineBasicMaterial({color:i%6===0?0xe0f2fe:i%3===0?0x7dd3fc:0x6366f1,transparent:true,opacity:(i%6===0?.55:i%3===0?.38:.18)*calibrationScale})));}
   // A faint backdrop plane leaves the node cloud, rather than orbital chrome, as the focal point.
   const ringOpacityScale=quietSpatial?QUIET_COSMOS_STYLE.backgroundRingOpacityScale:1;
   const haloDisc=new T.Mesh(new T.RingGeometry(radius*.66,radius*1.44,72),new T.MeshBasicMaterial({color:0x4f46e5,transparent:true,opacity:.045*ringOpacityScale,side:T.DoubleSide,depthWrite:false}));haloDisc.scale.y=.82;haloDisc.position.z=-19;group.add(haloDisc);
   const horizonRim=new T.Mesh(new T.RingGeometry(radius*1.44,radius*1.58,96),new T.MeshBasicMaterial({color:0x67e8f9,transparent:true,opacity:.055*ringOpacityScale,blending:T.AdditiveBlending,side:T.DoubleSide,depthWrite:false}));horizonRim.scale.y=.82;horizonRim.position.z=-18;group.add(horizonRim);
   if(quietSpatial){
    // A restrained green-teal center haze evokes the reference's lit star cluster
    // without restoring its broad nebula wash or affecting other formations.
    const centerGlow=new T.Sprite(new T.SpriteMaterial({map:glow,color:QUIET_COSMOS_STYLE.centerGlowColor,transparent:true,opacity:QUIET_COSMOS_STYLE.centerGlowOpacity,blending:T.AdditiveBlending,depthWrite:false}));
    centerGlow.scale.set(QUIET_COSMOS_STYLE.centerGlowScale,QUIET_COSMOS_STYLE.centerGlowScale*QUIET_COSMOS_STYLE.centerGlowAspect,1);centerGlow.position.set(0,QUIET_COSMOS_STYLE.centerGlowOffsetY,QUIET_COSMOS_STYLE.centerGlowDepth);centerGlow.renderOrder=-1;group.add(centerGlow);
   }
   const nearPoints:number[]=[],nearColors:number[]=[],nearHaloPoints:number[]=[],nearHaloColors:number[]=[],farPoints:number[]=[];const random=rand(913),colorRandom=rand(914);
   const nearCount=quietSpatial?QUIET_COSMOS_STYLE.nearPointCount:300,farCount=quietSpatial?QUIET_COSMOS_STYLE.farPointCount:180;
   for(let i=0;i<nearCount;i++){
    let a:number;
    if(quietSpatial){
     const upperRoll=random();
     if(upperRoll<QUIET_COSMOS_STYLE.nearPointUpperArcBias)a=Math.PI*.25+random()*Math.PI*.5;
     else if(upperRoll<QUIET_COSMOS_STYLE.nearPointUpperArcBias+QUIET_COSMOS_STYLE.nearPointLowerWarmBias)a=Math.PI*QUIET_COSMOS_STYLE.nearPointLowerWarmArcStart+random()*Math.PI*QUIET_COSMOS_STYLE.nearPointLowerWarmArcSpan;
     else a=random()*Math.PI*2;
    }else a=random()*Math.PI*2;
    const sample=random(),r=cosmosNearPointRadius(sample,quietSpatial);
    const x=Math.cos(a)*r,y=Math.sin(a)*r*.84+(quietSpatial?r*QUIET_COSMOS_STYLE.nearPointVerticalBias:0),z=-18-random()*65;
    nearPoints.push(x,y,z);
    if(quietSpatial){
     const colorSample=(a/(Math.PI*2)+(colorRandom()-.5)*.08+1)%1;
     const tint=new T.Color(cosmosNearPointColor(colorSample,true));nearColors.push(tint.r,tint.g,tint.b);
     if(i%7===0||(Math.sin(a)>.35&&i%3===0)||(Math.sin(a)<-.65&&i%2===0)){nearHaloPoints.push(x,y,z);nearHaloColors.push(tint.r,tint.g,tint.b);}
    }
   }
   for(let i=0;i<farCount;i++){const a=random()*Math.PI*2,r=140+random()*240;farPoints.push(Math.cos(a)*r,Math.sin(a)*r*.88,-105-random()*90);}
   const pointOpacityScale=quietSpatial?QUIET_COSMOS_STYLE.pointOpacityScale:1;
   const pointSizeScale=quietSpatial?QUIET_COSMOS_STYLE.pointSizeScale:1;
   const farPointSizeScale=quietSpatial?QUIET_COSMOS_STYLE.farPointSizeScale:1;
   const nearGeo=new T.BufferGeometry();nearGeo.setAttribute("position",new T.Float32BufferAttribute(nearPoints,3));
   if(quietSpatial)nearGeo.setAttribute("color",new T.Float32BufferAttribute(nearColors,3));
   const nearMaterial=new T.PointsMaterial({color:quietSpatial?0xffffff:0x93c5fd,size:.72*pointSizeScale,transparent:true,opacity:.68*pointOpacityScale,depthWrite:false,vertexColors:quietSpatial});
   group.add(new T.Points(nearGeo,nearMaterial));
   if(quietSpatial&&nearHaloPoints.length){
    const haloGeo=new T.BufferGeometry();haloGeo.setAttribute("position",new T.Float32BufferAttribute(nearHaloPoints,3));haloGeo.setAttribute("color",new T.Float32BufferAttribute(nearHaloColors,3));
    const haloMaterial=new T.PointsMaterial({color:0xffffff,map:glow,size:.72*pointSizeScale*QUIET_COSMOS_STYLE.nearHaloSizeScale,transparent:true,opacity:QUIET_COSMOS_STYLE.nearHaloOpacityScale*pointOpacityScale,blending:T.AdditiveBlending,depthWrite:false,vertexColors:true});
    group.add(new T.Points(haloGeo,haloMaterial));
   }
   const farGeo=new T.BufferGeometry();farGeo.setAttribute("position",new T.Float32BufferAttribute(farPoints,3));group.add(new T.Points(farGeo,new T.PointsMaterial({color:0xd8b4fe,size:1.1*farPointSizeScale,transparent:true,opacity:.32*pointOpacityScale,depthWrite:false})));
  }else{
   const floorY=-42,floorRadius=radius*1.19;
   const roof=ring(floorRadius*.90,.95,tint,.34);roof.rotation.x=Math.PI/2;roof.position.y=radius*.38;group.add(roof);
   const roofInner=ring(floorRadius*.83,.34,0x7dd3fc,.24);roofInner.rotation.x=Math.PI/2;roofInner.position.y=radius*.39;group.add(roofInner);
   const deckTex=polarDeckTexture(root.color);
   const floor=new T.Mesh(new T.CircleGeometry(floorRadius,72),new T.MeshStandardMaterial({map:deckTex,color:0xffffff,emissive:0x101c3a,emissiveIntensity:.45,metalness:.72,roughness:.32,transparent:true,opacity:.96}));floor.rotation.x=-Math.PI/2;floor.position.y=floorY;group.add(floor);
   const outer=new T.Mesh(new T.CylinderGeometry(floorRadius,floorRadius*.96,4,72),new T.MeshStandardMaterial({color:0x0b1228,metalness:.72,roughness:.32,emissive:tint,emissiveIntensity:.10}));outer.position.y=floorY-2.5;group.add(outer);
   for(let i=0;i<5;i++){const rr=ring(floorRadius*(.22+i*.19),i===4?.68:.24,i%2===0?tint:0x7dd3fc,i===4?.72:.28);rr.rotation.x=Math.PI/2;rr.position.y=floorY+.6;group.add(rr);}
   // Fine compass ticks etched around the deck perimeter.
   for(let i=0;i<36;i++){const a=i*Math.PI/18,rIn=floorRadius*(i%3===0?.87:.91),rOut=floorRadius*.96;const tickGeo=new T.BufferGeometry().setFromPoints([new T.Vector3(Math.cos(a)*rIn,floorY+.65,Math.sin(a)*rIn),new T.Vector3(Math.cos(a)*rOut,floorY+.65,Math.sin(a)*rOut)]);group.add(new T.Line(tickGeo,new T.LineBasicMaterial({color:i%3===0?0x7dd3fc:tint,transparent:true,opacity:i%3===0?.44:.22})));}
   // Architectural rear panels follow the domain's visual theme, while all records remain independent.
   const random=rand(hash(world));for(let i=0;i<7;i++){const a=Math.PI*(.98+i*.17),x=Math.cos(a)*floorRadius*.91,z=Math.sin(a)*floorRadius*.91,h=radius*(.17+random()*.15);const panel=panelBox(radius*.09,h,radius*.055,0x242e51);panel.position.set(x,floorY+h/2,z);panel.rotation.y=-a+Math.PI/2;group.add(panel);const led=panelBox(radius*.09,1.4,radius*.056,tint);led.position.copy(panel.position).add(new T.Vector3(0,h/2,0));led.rotation.y=panel.rotation.y;group.add(led);}
   for(let i=0;i<12;i++){const a=i*Math.PI/6,mark=panelBox(radius*.045,.4,radius*.13,tint);mark.position.set(Math.cos(a)*floorRadius*.91,floorY+.45,Math.sin(a)*floorRadius*.91);mark.rotation.y=-a;group.add(mark);}

  }
  // Balanced three-point studio lighting: crisp cyan key, warm champagne rim, indigo fill.
  const light=new T.PointLight(tint,2400,760,1.6);light.position.set(-55,95,115);group.add(light);const fill=new T.AmbientLight(0x9fb8ff,1.6);group.add(fill);const keyLight=new T.DirectionalLight(0xe0f2fe,2.15);keyLight.position.set(72,155,118);group.add(keyLight);const warmRim=new T.DirectionalLight(0xf6d9a6,1.25);warmRim.position.set(-95,62,-125);group.add(warmRim);const rimLight=new T.DirectionalLight(tint,1.65);rimLight.position.set(40,-35,-120);group.add(rimLight);
  return {group,dispose:()=>disposeGroup(group)};
 }
 return {background:bg,node,environment,dispose:()=>{bg.dispose();glow.dispose();for(const t of iconCache.values())t.dispose();iconCache.clear();}};
}
