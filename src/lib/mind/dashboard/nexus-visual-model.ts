import type { NexusNode,NexusScene,NexusState } from "./nexus-data.ts";
export type NexusVector={x:number;y:number;z:number};
const sectorOrder=["agents","connections","knowledge","memory","trading","voice","models","chat","intelligence","build","browser","automations","media","social","finance","infrastructure","activity","controls"];
export const NEXUS_SECTORS=["Core operations","Intelligence & work","System services"] as const;
export const NEXUS_STATE_COLORS:Record<NexusState,string>={observed:"#51e5b0",active:"#69ddff",attention:"#ffc66f",unavailable:"#ff7996",unknown:"#a2acc7",saved:"#8ca8ff"};
export function nexusPageSize(width:number,root:boolean){return width<570?6:root?width>=1150?18:12:8;}
export function nexusNodeRadius(n:Pick<NexusNode,"kind">){return n.kind==="core"?33:n.kind==="world"?14.2:14.5;}
export function nexusPage(scene:NexusScene,root:boolean,width:number,page:number){
 const core=scene.nodes[0];const children=scene.nodes.slice(1);
 const sorted=root?[...children].sort((a,b)=>sectorOrder.indexOf(a.id)-sectorOrder.indexOf(b.id)):children;
 const size=nexusPageSize(width,root),pages=Math.max(1,Math.ceil(sorted.length/size)),index=Math.min(Math.max(0,page),pages-1);
 const nodes=[core,...sorted.slice(index*size,index*size+size)].filter(Boolean),ids=new Set(nodes.map(n=>n.id));
 return {scene:{nodes,links:scene.links.filter(e=>ids.has(e.source)&&ids.has(e.target))},pages,index,total:sorted.length,label:root&&size===6&&sorted.length===18?NEXUS_SECTORS[index]:"Page "+(index+1)};
}
/** Stable facing-plane orbit, with depth and physical coordinates for free 360° rotation. */
export function nexusPositions(nodes:readonly NexusNode[],root:boolean,aspect=1){
 const result=new Map<string,NexusVector>();if(!nodes.length)return result;result.set(nodes[0].id,{x:0,y:0,z:0});
 const count=nodes.length-1;
 if(!root){
  const radius=count<=4?91:count<=6?108:135,stretch=Math.min(1.38,Math.max(1,aspect*.78));
  for(let i=0;i<count;i++){const a=Math.PI*2*i/Math.max(1,count)+Math.PI/Math.max(1,count);result.set(nodes[i+1].id,{x:Math.cos(a)*radius*stretch,y:0,z:Math.sin(a)*radius});}
  return result;
 }
 const radius=count<=6?86:count<=12?126:158;
 const inner=count>12?6:0;
 for(let i=0;i<count;i++){
  const isInner=i<inner,ringCount=isInner?inner:count-inner,j=isInner?i:i-inner;
  const r=isInner?87:radius,angle=Math.PI/2-j*Math.PI*2/Math.max(1,ringCount)+(inner&&!isInner?Math.PI/ringCount:0);
  result.set(nodes[i+1].id,{x:Math.cos(angle)*r*Math.min(1.52,Math.max(1,aspect*.84)),y:Math.sin(angle)*r*(count>12?.80:.88),z:Math.sin(angle*2)*(root?8:13)+(isInner?8:0)});
 }
 return result;
}
export function nexusCameraDistance(nodes:readonly NexusNode[],positions:ReadonlyMap<string,NexusVector>,width:number,height:number,fov=50){
 const aspect=Math.max(.3,width/Math.max(1,height)),t=Math.tan(fov*Math.PI/360);
 let boundX=45,boundY=45,depth=0;
 for(const node of nodes){const p=positions.get(node.id);if(!p)continue;const r=nexusNodeRadius(node)+6;boundX=Math.max(boundX,Math.abs(p.x)+r);boundY=Math.max(boundY,Math.abs(p.y)+r+15);depth=Math.max(depth,Math.abs(p.z));}
 return Math.max(145,Math.max(boundY/t,boundX/(t*aspect))*1.12+depth);
}
/** A pulse means a recent recorded operation on an explicit relation, never invented network traffic. */
export function nexusRecentActive(n:Pick<NexusNode,"state"|"at">|undefined,now=Date.now()){
 if(!n||n.state!=="active"||!n.at)return false;const at=Date.parse(n.at);return Number.isFinite(at)&&now-at>=0&&now-at<=120000;
}
export function nexusLinkPulse(kind:string,a:Pick<NexusNode,"state"|"at">|undefined,b:Pick<NexusNode,"state"|"at">|undefined,now=Date.now()){
 return kind==="relationship"&&(nexusRecentActive(a,now)||nexusRecentActive(b,now));
}

export function nexusRoomCameraDistance(nodes:readonly NexusNode[],positions:ReadonlyMap<string,NexusVector>,width:number,height:number,fov=48){
 const radius=Math.max(90,...[...positions.values()].map(p=>Math.hypot(p.x,p.z))),aspect=Math.max(.3,width/Math.max(1,height)),t=Math.tan(fov*Math.PI/360);
 const horizontal=radius*1.17+18,vertical=radius*.78+57;
 return Math.max(220,Math.max(horizontal/(aspect*t),vertical/t)*1.08);
}
export function nexusRoomCamera(distance:number):NexusVector{return {x:0,y:distance*.64,z:distance*Math.sqrt(1-.64*.64)};}
