import assert from "node:assert/strict";import {test} from "node:test";
import {makeNexusScene} from "./nexus-data.ts";
import {nexusPositions,nexusPage,nexusCameraDistance,nexusLinkPulse,nexusRecentActive,nexusRoomCameraDistance,nexusRoomCamera,nexusOverviewBranches,placeNexusLabels,nexusZoomPose,nexusAutomaticOrbit} from "./nexus-visual-model.ts";
test("mobile sectors expose all 18 worlds exactly once and preserve the core",()=>{
 const root=makeNexusScene([],"nexus");const pages=[0,1,2].map(i=>nexusPage(root,true,390,i));
 assert.equal(pages[0].pages,3);assert.equal(pages[0].scene.nodes.length,7);
 assert.equal(new Set(pages.flatMap(p=>p.scene.nodes.slice(1).map(n=>n.id))).size,18);
 assert.ok(pages.every(p=>p.scene.links.every(e=>p.scene.nodes.some(n=>n.id===e.source)&&p.scene.nodes.some(n=>n.id===e.target))));
 const desktop=nexusPage(root,true,1250,0);assert.equal(desktop.scene.nodes.length,19);assert.equal(nexusPage(root,true,800,0).scene.nodes.length,13);
});
test("3D positions are deterministic and camera fit responds to portrait aspect",()=>{
 const scene=makeNexusScene([],"nexus"),a=nexusPositions(scene.nodes,true),b=nexusPositions(scene.nodes,true);assert.deepEqual(a,b);
 assert.equal(new Set([...a.values()].map(p=>JSON.stringify(p))).size,scene.nodes.length);
 assert.ok(nexusCameraDistance(scene.nodes,a,350,450)>nexusCameraDistance(scene.nodes,a,800,450));
});
test("only recent recorded active relationship evidence permits motion",()=>{
 const now=Date.parse("2026-11-30T12:00:00Z"),active={state:"active" as const,at:new Date(now-1000).toISOString()},old={...active,at:new Date(now-121000).toISOString()};
 assert.equal(nexusRecentActive(active,now),true);assert.equal(nexusRecentActive(old,now),false);assert.equal(nexusLinkPulse("contains",active,undefined,now),false);assert.equal(nexusLinkPulse("relationship",active,undefined,now),true);assert.equal(nexusLinkPulse("relationship",old,undefined,now),false);
});

test("inner worlds use a physical room floor and perspective camera, not the overview plane",()=>{const scene=makeNexusScene([{id:"a",world:"agents",name:"Agent A",state:"saved",detail:"",at:null},{id:"b",world:"agents",name:"Agent B",state:"active",detail:"",at:null}],"agents");const room=nexusPositions(scene.nodes,false,1.5);assert.ok([...room.values()].every(p=>p.y===0));assert.ok([...room.values()].some(p=>p.z!==0));const d=nexusRoomCameraDistance(scene.nodes,room,800,440),c=nexusRoomCamera(d);assert.ok(c.y>0&&c.z>0);assert.ok(Math.abs(Math.hypot(c.x,c.y,c.z)-d)<.0001);});

test("overview satellites are bounded, real and linked only to visible domains",()=>{
 const records=Array.from({length:20},(_,i)=>({id:"agent:"+i,world:"agents",name:"Agent "+i,state:i===19?"attention" as const:"saved" as const,detail:"",at:null}));
 const scene=makeNexusScene(records,"nexus");
 const page=nexusPage(scene,true,1000,0).scene;
 const augmented=nexusOverviewBranches(page,records,1000,true);
 const previews=augmented.nodes.filter(n=>n.preview);
 assert.equal(previews.length,1);assert.equal(previews[0].id,"agent:19");
 assert.ok(augmented.links.some(e=>e.source==="agents"&&e.target==="agent:19"&&e.kind==="contains"));
 const pos=nexusPositions(augmented.nodes,true,1.8),a=pos.get("agents")!,b=pos.get("agent:19")!;
 assert.ok(Math.hypot(b.x,b.y)>Math.hypot(a.x,a.y));assert.equal(nexusOverviewBranches(page,records,390,true),page);
 assert.equal(nexusOverviewBranches(page,records,1000,false),page);
});

test("projected secondary labels never cover a primary mesh or another label",()=>{
 const targets=[{id:"agents",x:160,y:101,radius:23,width:95,height:30,priority:4},{id:"run:r",x:150,y:64,radius:8,width:100,height:24,priority:1},{id:"core",x:160,y:200,radius:40,width:140,height:34,priority:3},{id:"voice",x:270,y:105,radius:18,width:85,height:30,priority:4}];
 const result=placeNexusLabels(targets,340,370);
 assert.ok(result.has("agents"));
 for(const [id,p] of result){const n=targets.find(t=>t.id===id)!;const rect={l:p.left-n.width/2,r:p.left+n.width/2,t:p.top,b:p.top+n.height};for(const other of targets){const x=Math.max(rect.l,Math.min(rect.r,other.x)),y=Math.max(rect.t,Math.min(rect.b,other.y));assert.ok(Math.hypot(x-other.x,y-other.y)>=other.radius+2.99,"Label "+id+" covers mesh "+other.id);}}
});

test("zoom preserves a panned inspection target and clamps camera distance",()=>{
 const pose={position:{x:100,y:20,z:400},target:{x:100,y:20,z:0}};
 assert.deepEqual(nexusZoomPose(pose,.5),{position:{x:100,y:20,z:200},target:pose.target});
 assert.equal(nexusZoomPose(pose,.01).position.z,85);assert.equal(nexusZoomPose(pose,100).position.z,1500);assert.equal(nexusZoomPose(pose,NaN),pose);
});
test("automatic orbit is strictly opt-in and respects motion preference, pan, input and transitions",()=>{
 assert.equal(nexusAutomaticOrbit(true,true,false,false,false,false),true);
 for(const flags of [[false,true,false,false,false,false],[true,false,false,false,false,false],[true,true,true,false,false,false],[true,true,false,true,false,false],[true,true,false,false,true,false],[true,true,false,false,false,true]])assert.equal(nexusAutomaticOrbit(...flags as [boolean,boolean,boolean,boolean,boolean,boolean]),false);
});
