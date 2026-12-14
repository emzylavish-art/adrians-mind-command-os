import type { NexusNode,NexusRecord,NexusScene,NexusState } from "./nexus-data.ts";
export type NexusVector={x:number;y:number;z:number};
export type NexusCameraPose={position:NexusVector;target:NexusVector};
/** Zoom around the actual inspection target instead of the world origin after panning. */
export function nexusZoomPose(pose:NexusCameraPose,factor:number):NexusCameraPose{
 const {position:p,target:t}=pose,dx=p.x-t.x,dy=p.y-t.y,dz=p.z-t.z,length=Math.hypot(dx,dy,dz);
 if(!Number.isFinite(factor)||factor<=0||!Number.isFinite(length)||length<.001)return pose;
 const scale=Math.max(85,Math.min(1500,length*factor))/length;
 return {position:{x:t.x+dx*scale,y:t.y+dy*scale,z:t.z+dz*scale},target:{...t}};
}
export function nexusAutomaticOrbit(requested:boolean,enabled:boolean,pan:boolean,reduced:boolean,interacting:boolean,transitioning:boolean){return requested&&enabled&&!pan&&!reduced&&!interacting&&!transitioning;}
const sectorOrder=["agents","connections","knowledge","memory","trading","voice","models","chat","intelligence","build","browser","automations","media","social","finance","infrastructure","activity","controls"];
export const NEXUS_SECTORS=["Core operations","Intelligence & work","System services"] as const;
export const NEXUS_STATE_COLORS:Record<NexusState,string>={observed:"#51e5b0",active:"#69ddff",attention:"#ffc66f",unavailable:"#ff7996",unknown:"#a2acc7",saved:"#8ca8ff"};
export function nexusPageSize(width:number,root:boolean){return width<570?6:root?width>=1150?18:12:8;}
export function nexusNodeRadius(n:Pick<NexusNode,"kind">&Partial<Pick<NexusNode,"preview"|"world">>){return n.preview?6.2:n.kind==="core"?n.world==="nexus"?42:32:n.kind==="world"?16:14.5;}
export function nexusPage(scene:NexusScene,root:boolean,width:number,page:number){
 const core=scene.nodes[0];const children=scene.nodes.slice(1);
 const sorted=root?[...children].sort((a,b)=>sectorOrder.indexOf(a.id)-sectorOrder.indexOf(b.id)):children;
 const size=nexusPageSize(width,root),pages=Math.max(1,Math.ceil(sorted.length/size)),index=Math.min(Math.max(0,page),pages-1);
 const nodes=[core,...sorted.slice(index*size,index*size+size)].filter(Boolean),ids=new Set(nodes.map(n=>n.id));
 return {scene:{nodes,links:scene.links.filter(e=>ids.has(e.source)&&ids.has(e.target))},pages,index,total:sorted.length,label:root&&size===6&&sorted.length===18?NEXUS_SECTORS[index]:"Page "+(index+1)};
}

/** Add actual retained-record satellites only to the overview's visible domain page.
 * They are navigable, never invented and never counted as additional domains or live traffic.
 */
export function nexusOverviewBranches(scene:NexusScene,records:readonly NexusRecord[],width:number,enabled:boolean):NexusScene{
 if(!enabled||width<880||scene.nodes[0]?.id!=="nexus")return scene;
 const visible=scene.nodes.filter(n=>n.kind==="world");
 const priority:Record<NexusState,number>={unavailable:6,attention:5,active:4,observed:3,saved:2,unknown:1};
 const children:NexusNode[]=[];
 for(const world of visible){
  const options=records.filter(r=>r.world===world.id&&!r.id.startsWith("feature:")&&!r.id.startsWith("unavailable:")&&r.id!==world.id);
  const chosen=[...options].sort((a,b)=>priority[b.state]-priority[a.state]||(b.at??"").localeCompare(a.at??"")||a.id.localeCompare(b.id))[0];
  if(chosen)children.push({...chosen,kind:"record",preview:true,parent:world.id,color:world.color});
 }
 const selected=children.sort((a,b)=>priority[b.state]-priority[a.state]||a.id.localeCompare(b.id)).slice(0,width>=1150?10:7);
 return {nodes:[...scene.nodes,...selected],links:[...scene.links,...selected.map(n=>({source:n.parent!,target:n.id,kind:"contains" as const}))]};
}

/** Stable facing-plane orbit, with depth and physical coordinates for free 360° rotation. */
export function nexusPositions(nodes:readonly NexusNode[],root:boolean,aspect=1){
 const result=new Map<string,NexusVector>();if(!nodes.length)return result;result.set(nodes[0].id,{x:0,y:0,z:0});
 const main=nodes.slice(1).filter(n=>!n.preview);
 const count=main.length;
 if(!root){
  const radius=count<=4?91:count<=6?108:135,stretch=Math.min(1.38,Math.max(1,aspect*.78));
  for(let i=0;i<count;i++){const a=Math.PI*2*i/Math.max(1,count)+Math.PI/Math.max(1,count);result.set(main[i].id,{x:Math.cos(a)*radius*stretch,y:0,z:Math.sin(a)*radius});}
  return result;
 }
 const radius=count<=6?92:count<=12?133:166;
 const inner=count>12?6:0;
 for(let i=0;i<count;i++){
  const isInner=i<inner,ringCount=isInner?inner:count-inner,j=isInner?i:i-inner;
  const r=isInner?91:radius,angle=Math.PI/2-j*Math.PI*2/Math.max(1,ringCount)+(inner&&!isInner?Math.PI/ringCount:0);
  result.set(main[i].id,{x:Math.cos(angle)*r*Math.min(1.62,Math.max(1,aspect*.86)),y:Math.sin(angle)*r*(count>12?.78:.86),z:Math.sin(angle*2)*8+(isInner?8:0)});
 }
 for(const n of nodes.filter(n=>n.preview)){const p=n.parent?result.get(n.parent):undefined;if(!p)continue;const mag=Math.hypot(p.x,p.y)||1;const side=p.y>=0?1:-1;result.set(n.id,{x:p.x+p.x/mag*34-p.y/mag*9*side,y:p.y+p.y/mag*34+p.x/mag*9*side,z:p.z+6});}
 return result;
}
export function nexusCameraDistance(nodes:readonly NexusNode[],positions:ReadonlyMap<string,NexusVector>,width:number,height:number,fov=50){
 const aspect=Math.max(.3,width/Math.max(1,height)),t=Math.tan(fov*Math.PI/360);
 let boundX=45,boundY=45,depth=0;
 for(const node of nodes){const p=positions.get(node.id);if(!p)continue;const r=nexusNodeRadius(node)+6;boundX=Math.max(boundX,Math.abs(p.x)+r);boundY=Math.max(boundY,Math.abs(p.y)+r+(node.preview?10:15));depth=Math.max(depth,Math.abs(p.z));}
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

/** Place the actual accessible labels without covering any projected mesh hit area.
 * Secondary satellites yield first; every record remains available in the directory.
 * The algorithm is screen-space only and never changes a node's 3D identity.
 */
export type NexusLabelTarget={id:string;x:number;y:number;radius:number;width:number;height:number;priority:number};
export type NexusLabelPlacement={left:number;top:number};
type LabelRect={left:number;right:number;top:number;bottom:number};
export function placeNexusLabels(targets:readonly NexusLabelTarget[],width:number,height:number){
 const placed=new Map<string,NexusLabelPlacement>(),boxes:LabelRect[]=[];
 const ordered=[...targets].filter(n=>[n.x,n.y,n.radius,n.width,n.height].every(Number.isFinite)).sort((a,b)=>b.priority-a.priority||a.id.localeCompare(b.id));
 for(const n of ordered){
  const w=Math.min(width-8,Math.max(12,n.width)),h=Math.min(height-8,Math.max(12,n.height));
  if(w<=0||h<=0)continue;
  const r=Math.max(2,n.radius)+7;
  const choices=[[n.x,n.y+r],[n.x,n.y-r-h],[n.x+r+w/2,n.y-h/2],[n.x-r-w/2,n.y-h/2]];
  for(const sign of [-1,1])for(const vertical of [-1,1])choices.push([n.x+sign*(r*.74+w*.34),n.y+vertical*(r*.78+(vertical<0?h:0))]);
  for(const [cx,cy] of choices){
   const center=Math.max(w/2+4,Math.min(width-w/2-4,cx)),top=Math.max(4,Math.min(height-h-4,cy));
   const rect={left:center-w/2,right:center+w/2,top,bottom:top+h};
   const overlaps=ordered.some(o=>{const x=Math.max(rect.left,Math.min(rect.right,o.x)),y=Math.max(rect.top,Math.min(rect.bottom,o.y));return Math.hypot(x-o.x,y-o.y)<Math.max(2,o.radius)+3;});
   const overlapsLabel=boxes.some(b=>rect.left<b.right+3&&rect.right>b.left-3&&rect.top<b.bottom+3&&rect.bottom>b.top-3);
   if(overlaps||overlapsLabel)continue;
   placed.set(n.id,{left:center,top});boxes.push(rect);break;
  }
 }
 return placed;
}
