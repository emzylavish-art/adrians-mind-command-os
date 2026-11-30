import type { NexusRecord,NexusScene,NexusState } from "./nexus-data.ts";
export type NexusFilter="all"|"attention"|"active"|"observed"|"saved"|"unknown";
export function nexusEvidence(rows:readonly NexusRecord[]):Record<NexusState,number>{
  const counts={observed:0,active:0,attention:0,unavailable:0,unknown:0,saved:0};for(const row of rows)counts[row.state]++;return counts;
}
export function nexusFilter(scene:NexusScene,filter:NexusFilter):NexusScene{
  if(filter==="all")return scene;
  const nodes=scene.nodes.filter(n=>n.kind==="core"||(filter==="attention"?(n.state==="attention"||n.state==="unavailable"):n.state===filter));
  const visible=new Set(nodes.map(n=>n.id));return {nodes,links:scene.links.filter(e=>visible.has(e.source)&&visible.has(e.target))};
}
export function nexusHistoryBins(history:readonly {at:string;state:string}[],generatedAt?:string){
  const end=generatedAt?Date.parse(generatedAt):NaN,window=86400000,interval=window/8;
  const bins=Array.from({length:8},()=>({total:0,acknowledged:0,failed:0,unknown:0}));
  if(Number.isFinite(end))for(const row of history){const t=Date.parse(row.at);if(!Number.isFinite(t)||t<end-window||t>end)continue;const b=bins[Math.min(7,Math.floor((t-end+window)/interval))];b.total++;if(row.state==="succeeded")b.acknowledged++;else if(row.state==="failed")b.failed++;else b.unknown++;}
  return {bins,total:bins.reduce((n,b)=>n+b.total,0),max:Math.max(0,...bins.map(b=>b.total))};
}
