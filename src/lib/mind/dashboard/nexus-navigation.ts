import { NEXUS_WORLDS,type NexusRecord } from "./nexus-data.ts";

const worldIds=new Set(NEXUS_WORLDS.map(w=>w.id));
export const isNexusWorld=(id:string)=>id==="nexus"||worldIds.has(id);
const recordId=(id:unknown):id is string=>typeof id==="string"&&id.length<=200&&(/^[a-z][a-z0-9-]*:[A-Za-z0-9][A-Za-z0-9._:/#&=?%-]*$/.test(id)||/^feature:\/\?section=[a-z-]+$/.test(id)||id==="feature:/gpt-wrapper");
export type NexusViewState={trail:string[];graphics:boolean;support:boolean;favorites:string[]};
export const DEFAULT_NEXUS_VIEW:NexusViewState={trail:["nexus"],graphics:true,support:true,favorites:[]};
export function nexusViewStorageKey(ownerId:string|null,epoch:string|null|undefined){
 // Do not restore private navigation across an unverified or different login instance.
 return ownerId&&epoch?"adrian:nexus-view:v2:"+JSON.stringify([ownerId,epoch]):null;
}
export function normalizeNexusView(value:unknown):NexusViewState{
 if(!value||typeof value!=="object"||Array.isArray(value))return DEFAULT_NEXUS_VIEW;
 const row=value as Record<string,unknown>,trail=["nexus"];
 if(Array.isArray(row.trail))for(const id of row.trail.slice(0,100)){
  if(typeof id!=="string"||trail.includes(id))continue;
  if(isNexusWorld(id)||recordId(id)&&trail.some(v=>worldIds.has(v)))trail.push(id);
 }
 const favorites=Array.isArray(row.favorites)?[...new Set(row.favorites.filter((id):id is string=>typeof id==="string"&&worldIds.has(id)))].slice(0,12):[];
 const recent=trail.length<=21?trail:["nexus",...trail.slice(-19)];
 if(!recent.slice(1).some(id=>worldIds.has(id))){const domain=[...trail].reverse().find(id=>worldIds.has(id));if(domain)recent.splice(1,0,domain);}
 return {trail:recent,graphics:row.graphics!==false,support:row.support!==false,favorites};
}
export function advanceNexusTrail(previous:readonly string[],canonical:readonly string[]){
 const target=canonical.at(-1)??"nexus";
 if(target==="nexus")return ["nexus"];
 const existing=previous.indexOf(target);if(existing>=0)return previous.slice(0,existing+1);
 // Search jumps add their real domain and preserve the trail back to the previous view.
 const domain=canonical.find(id=>worldIds.has(id));
 const latestDomain=[...previous].reverse().find(id=>worldIds.has(id));
 const existingDomain=domain&&latestDomain!==domain?previous.indexOf(domain):-1;
 const next=existingDomain>=0?previous.slice(0,existingDomain+1):[...previous];for(const id of canonical.slice(1)){if(!next.includes(id))next.push(id);}
 return normalizeNexusView({trail:next}).trail;
}
export function unavailableSelection(trail:readonly string[],records:readonly NexusRecord[]):NexusRecord|null{
 const id=trail.at(-1)??"nexus";if(isNexusWorld(id)||!recordId(id)||records.some(r=>r.id===id))return null;
 const world=[...trail].reverse().find(v=>worldIds.has(v));
 if(!world)return null;
 return {id,world,name:"Record unavailable",state:"unavailable",detail:"This record is not present in the current verified sources. Refresh or go back. No historical details or actions are exposed.",at:null,actions:[]};
}
