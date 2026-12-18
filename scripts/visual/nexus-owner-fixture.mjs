/** Actual signed-in dashboard UI with synthetic owner-bound transport. No live API, account or provider is used. */
import assert from "node:assert/strict";
import { mkdirSync,writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { installVisualFixture,VISUAL_FIXTURES } from "./fixture-states.mjs";
import { projectNexusWorkspace,NEXUS_WORLDS } from "../../src/lib/mind/dashboard/nexus-data.ts";
import { buildOperationalHealth } from "../../src/lib/mind/dashboard/operational-health.ts";
const origin=new URL(process.env.BASE_URL||"http://127.0.0.1:4195").origin;
const output=resolve(process.env.VISUAL_ARTIFACT_DIR||"artifacts/nexus-owner");
mkdirSync(output,{recursive:true});
const owner="fixture-owner",at=new Date().toISOString(),user={id:owner,email:"fixture@example.invalid",displayName:"Nexus fixture owner",emailVerified:true,sessionSource:"better-auth"};
const base=VISUAL_FIXTURES["chat-interrupted"].workspace();
const agents=[{id:"research",name:"Research agent · fixture",role:"research",archived:false,tools:["list_projects","search_notes","model"],updatedAt:at},{id:"build",name:"Build agent · fixture",role:"coding",tools:["list_projects"],updatedAt:at},{id:"ops",name:"Operations agent · fixture",role:"manager",tools:["list_projects","delegate"],updatedAt:at}];
const run={id:"research-run",agentId:"research",state:"running",step:1,maxSteps:3,createdAt:at,updatedAt:at,plan:[{id:"inspect",tool:"list_projects"},{id:"analyze",tool:"model"},{id:"report",tool:"search_notes"}],stepResults:[{stepId:"inspect",status:"success"}],verification:{state:"unverified"},externalOperation:{id:"op1",state:"succeeded",stepId:"inspect",startedAt:new Date(Date.now()-2000).toISOString(),finishedAt:at}};
const archivedChats=Array.from({length:85},(_,i)=>({id:"recent-"+i,title:"Recent fixture conversation "+i,updatedAt:at,temporary:false,messages:[]}));
const workspace={...base,chats:[...base.chats,...archivedChats,{id:"archive-only",title:"Archive-only record · fixture",updatedAt:"2024-01-01T00:00:00Z",temporary:false,messages:[{content:"PRIVATE_FIXTURE_MESSAGE_NOT_FOR_DASHBOARD"}]}],agents,runs:[run,{id:"run-build",agentId:"build",state:"paused",step:0,maxSteps:1,createdAt:at,updatedAt:at,plan:[{id:"step",tool:"list_projects"}],stepResults:[]}],projects:[{id:"project-demo",name:"Research workspace · fixture",lifecycle:"active",createdAt:at,updatedAt:at,tasks:[{id:"task",title:"Review evidence",status:"doing",updatedAt:at}]}],schedules:[{id:"daily",name:"Daily review · fixture",agentId:"ops",enabled:true,nextRunAt:new Date(Date.now()+600000).toISOString(),lastStatus:"ran",lastRunAt:at,executionTarget:"hosted-worker",timeZone:"UTC"}]};
workspace.usage=[{id:"model-fixture-1",operationId:"fixture-1",stage:"answer",chatId:"recent-0",channel:"chat",provider:"fixture-a",requestedModel:"fixture-small",model:"fixture-large",role:"primary",outcome:"completed",dispatched:true,promptTokens:42,completionTokens:18,at},{id:"model-fixture-2",operationId:"fixture-2",stage:"answer",chatId:"recent-1",channel:"chat",provider:"fixture-b",requestedModel:"fixture-small",model:"fixture-small",role:"helper",outcome:"completed",dispatched:true,promptTokens:0,completionTokens:5,at:new Date(Date.now()-7200000).toISOString()}];
workspace.chats.find(c=>c.id==="recent-0").agentId="research";workspace.chats.find(c=>c.id==="recent-0").projectId="project-demo";
let healthOwner=owner;
let revision="a".repeat(64),halted=false,haltRevision="1".repeat(64),policyPaused=false,policyRevision=4,healthReads=0;
const reviewed=[];
let dispatchPolicy={paused:false,dailyLimit:1000,revision:1,usedToday:7};
let financialPolicy={enabled:true,currency:"USD",revision:1,dailyLimitMicros:25_000_000,weeklyLimitMicros:100_000_000,monthlyLimitMicros:300_000_000,taskLimitMicros:5_000_000,approvalAboveMicros:10_000_000,freeOnly:false,providerMonthlyCaps:{},projectMonthlyCaps:{},ceilings:[]};
const financialSnapshot=()=>({policy:financialPolicy,totals:{dayMicros:7_000_000,weekMicros:7_000_000,monthMicros:7_000_000,unknownCount:0},ledger:[],reconciliations:[],approvals:[],verifiedFreeModels:[],incompleteHistory:false});
const rpc=(route,result)=>route.fulfill({json:{result,context:{}}});
const record=(id,world,name,state,detail,extra={})=>({id,world,name,state,detail,at,...extra});
function response(){
 const inventory=projectNexusWorkspace(workspace,true),health=buildOperationalHealth({now:Date.now(),runs:workspace.runs,storageReadable:true,snapshotUpdatedAt:at,revision:"a".repeat(40),worker:{state:"local",detail:"Synthetic worker heartbeat",heartbeatAt:at}});
 return {ok:true,ownerId:healthOwner,health,inventory,control:{state:halted?"on":"off",revision:haltRevision},workspaceRevision:revision,supplement:{records:[
  record("finance:budget","finance","Budget evidence · fixture","saved","Fixture account exposure · not an invoice"),
  record("finance:dispatch","controls","Provider request policy",policyPaused?"attention":"saved",policyPaused?"Fixture provider dispatch paused":"Fixture provider dispatch permitted",{controlVersion:String(policyRevision),actions:policyPaused?["resume_provider_requests"]:["pause_provider_requests"]}),
  record("build-session:fixture","build","Build session · fixture","active","Recorded fixture Build session"),
  record("device:fixture","infrastructure","Paired workstation · fixture","observed","Synthetic heartbeat",{heartbeat:true,source:"durable:device"}),
  record("device:stale","infrastructure","Older workstation · fixture","unknown","Synthetic older heartbeat",{heartbeat:true,at:new Date(Date.now()-125000).toISOString(),source:"durable:device"}),
  record("financial:fixture","finance","Accounted operation · fixture","observed","Synthetic reported USD cost",{source:"durable:financial",configuredProvider:"fixture-a",cost:{actualMicros:1250000,reservedMicros:2000000,basis:"provider_reported"}}),
  record("voice:fixture","voice","Speech receipt · fixture","observed","Synthetic recorded speech stage"),
  record("managed-browser:fixture","browser","Managed session · fixture","saved","Fixture managed browser")
 ],unavailable:[],partial:[]}};
}
const browser=await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE_PATH||undefined,headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
const report={synthetic:true,checks:[],failures:[]};
async function attach(context){
 await installVisualFixture(context,origin,"chat-interrupted",{workspace});
 // installVisualFixture clears storage, so set this after its initializer runs.
 // This suite verifies the authenticated dashboard, not the first-run guide.
 await context.addInitScript(() => {
  try { localStorage.setItem("amcos.first-steps.v1", JSON.stringify({ step: 0, dismissed: true })); } catch { /* isolated fixture storage */ }
 });
 await context.route(url=>url.origin===origin&&url.pathname==="/api/mind/session",route=>route.fulfill({json:{status:"authenticated",user,error:null}}));
 await context.route(url=>url.origin===origin&&url.pathname==="/api/mind/dashboard/health",route=>{if(new URL(route.request().url()).searchParams.has("watch"))return route.fulfill({status:503,json:{ok:false}});healthReads++;return route.fulfill({json:response()});});
 await context.route(url=>url.origin===origin&&url.pathname==="/api/mind/dashboard/status",route=>route.fulfill({json:{ok:true,generatedAt:at,bots:[],commits:[],constellationEdges:[],constellations:[],notionGraph:{available:false,pages:[],edges:[],botPageMap:{}},sources:{gitOk:false,locksOk:false,commitsSource:"none"},spend:{available:false}}}));
 await context.route(url=>url.origin===origin&&url.pathname==="/api/mind/dispatch-policy",async route=>{
  const url=new URL(route.request().url());
  if(url.searchParams.get("section")==="financial"){
   if(route.request().method()==="GET")return route.fulfill({json:{ok:true,financial:financialSnapshot()}});
   let input={};try{input=JSON.parse(route.request().postData()||"{}");}catch{/* fixture: ignore */}
   if(input.action==="financial_save"&&input.policy?.expectedRevision===financialPolicy.revision){
    const {expectedRevision,...nextPolicy}=input.policy;
    financialPolicy={...nextPolicy,revision:financialPolicy.revision+1};
    return route.fulfill({json:{ok:true,financial:financialSnapshot()}});
   }
   return route.fulfill({status:409,json:{ok:false,error:"Fixture financial policy revision changed."}});
  }
  if(route.request().method()==="GET")return route.fulfill({json:{ok:true,policy:dispatchPolicy}});
  let input={};try{input=JSON.parse(route.request().postData()||"{}");}catch{/* fixture: ignore */}
  if(typeof input.paused!=="boolean"||input.expectedRevision!==dispatchPolicy.revision||input.dailyLimit!==dispatchPolicy.dailyLimit)return route.fulfill({status:409,json:{ok:false,error:"Fixture policy revision changed."}});
  dispatchPolicy={...dispatchPolicy,paused:input.paused,revision:dispatchPolicy.revision+1};
  return route.fulfill({json:{ok:true}});
 });
 await context.route(url=>url.origin===origin&&url.pathname.startsWith("/_serverFn/"),async route=>{
  let name="";try{name=JSON.parse(Buffer.from(new URL(route.request().url()).pathname.split("/").at(-1),"base64url").toString("utf8")).export||"";}catch{/* unparseable serverFn path */}
  const body=route.request().postData()||"";
  if(/^ownerConnections(?:_|$)/.test(name))return rpc(route,{ownerId:owner,connections:[{id:"provider/fixture-a",section:"connected",name:"Model provider · fixture",detail:"Saved synthetic key metadata",status:"Key saved"},{id:"notion/workspace",section:"connected",name:"Notion · fixture",detail:"Synthetic grant",status:"Selected workspace"},{id:"mcp/tool",section:"tools",name:"MCP registry · fixture",detail:"Synthetic registry",status:"Authorization saved"}],unavailable:[]});
  if(/^ownerNotionGraph(?:_|$)/.test(name))return rpc(route,{ownerId:owner,summary:"Synthetic granted workspace",graph:{available:true,mode:"live",generatedAt:at,pages:[{id:"p1",title:"Research knowledge · fixture",url:"https://example.invalid",kind:"page",parentId:null,lastEdited:at,excerpt:""},{id:"p2",title:"Project notes · fixture",url:"https://example.invalid",kind:"page",parentId:"p1",lastEdited:at,excerpt:""}],edges:[{from:"p1",to:"p2",kind:"parent"}],botPageMap:{},stats:{pages:2,edges:1,botsMapped:0}}});
  if(/^searchNexusMetadata(?:_|$)/.test(name)){assert.ok(body.includes(owner));const query=body.includes("Archive-only record")?"Archive-only record":"Research";const exactId=body.includes("chat:archive-only")?"chat:archive-only":undefined;const result=projectNexusWorkspace(workspace,true,{query,exactId});return rpc(route,{ok:true,ownerId:owner,query,exactId:exactId??null,records:result.records,matches:result.matches,nextOffset:result.nextOffset,revision});}
  if(/^nexusCommand(?:_|$)/.test(name)){
   assert.ok(body.includes(owner)&&body.includes("reviewed"),"Reviewed command must bind fixture owner");
   reviewed.push(body);
   if(body.includes("pause_run")&&body.includes("research-run")){run.state="paused";revision="b".repeat(64);return rpc(route,{ok:true,message:"Fixture run pause acknowledged.",recordId:"run:research-run"});}
   if(body.includes("create_schedule_draft")&&body.includes("research")){assert.ok(body.includes("Fixture review")&&body.includes("List projects"));workspace.schedules.push({id:"draft-created",name:"Fixture review",agentId:"research",enabled:false,intervalMinutes:60,nextRunAt:new Date(Date.now()+3600000).toISOString(),executionEnvironment:"device",timeZone:"UTC"});revision="d".repeat(64);return rpc(route,{ok:true,message:"Fixture automation draft saved disabled.",recordId:"schedule:draft-created"});}
   if(body.includes("pause_provider_requests")&&body.includes("dispatch")){policyPaused=true;policyRevision++;return rpc(route,{ok:true,message:"Fixture dispatch pause acknowledged.",recordId:"finance:dispatch"});}
   return rpc(route,{ok:false,error:"Fixture command refused."});
  }
  if(/^setExecutionHalt(?:_|$)/.test(name)){assert.ok(body.includes(owner));reviewed.push(body);halted=true;haltRevision="2".repeat(64);return rpc(route,{ok:true,halted:true,cancellation:{cancelled:0,pending:0,unknown:0}});}
  if(/^loadMindCopy(?:_|$)/.test(name))return rpc(route,{ok:true,workspace,revision});
  if(/^readExecutionControl(?:_|$)/.test(name))return rpc(route,{state:halted?"on":"off",revision:haltRevision});
  return route.fallback();
 });
 await context.addInitScript(()=>{
  window.__nexusStreamOpen=0;window.__nexusStreamClosed=0;
  const original=window.fetch.bind(window);
  window.fetch=async(input,init)=>{
   const url=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url,location.href);
   if(url.origin!==location.origin||url.pathname!=="/api/mind/dashboard/health"||!url.searchParams.has("watch"))return original(input,init);
   const encoder=new TextEncoder();
   window.__nexusStreamOpen++;
   const signal=init?.signal??(typeof Request!=="undefined"&&input instanceof Request?input.signal:undefined);
   let push;const stream=new ReadableStream({start(controller){controller.enqueue(encoder.encode("event: ready\ndata: 1\n\n"));push=()=>{try{controller.enqueue(encoder.encode("event: changed\ndata: 1\n\n"));return true;}catch{return false;}};window.__nexusPush=push;signal?.addEventListener("abort",()=>{window.__nexusStreamClosed++;try{controller.close();}catch{/* stream already closed */}if(window.__nexusPush===push)window.__nexusPush=undefined;},{once:true});if(signal?.aborted){window.__nexusStreamClosed++;try{controller.close();}catch{/* stream already closed */}}},cancel(){window.__nexusStreamClosed++;if(window.__nexusPush===push)window.__nexusPush=undefined;}});
   return new Response(stream,{headers:{"content-type":"text/event-stream"}});
  };
 });
}
async function snap(page,name){await page.screenshot({path:resolve(output,name+".png"),fullPage:false});}
async function ensurePanelsMode(nexus){
 const toPanels=nexus.locator('button[title="Switch to world panels"]');
 if(await toPanels.count()) await toPanels.click();
 await nexus.locator('button[title="Switch to telemetry table"]').waitFor({timeout:10000});
}
async function snapTop(page,name){await page.getByTestId("command-nexus").evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));await page.waitForTimeout(120);await snap(page,name);}
async function runCheck(page,name,fn){try{const detail=await fn();report.checks.push({name,status:"passed",detail});console.log("PASS",name);}catch(error){report.failures.push({name,error:String(error)});await snap(page,name+"-failed").catch(()=>{});console.log("FAIL",name,String(error));
 // Keep a failed visual check from contaminating every later transition. Close
 // Spotlight/Controls overlays and stop an unfinished synthetic Speak call.
 try{const closePalette=page.getByRole("button",{name:"Close Spotlight search",exact:true});if(await closePalette.count())await closePalette.click({force:true});}catch{/* fixture: ignore */}
 try{const menu=page.getByTestId("controls-menu");if(await menu.count()){const trigger=page.getByRole("button",{name:"Open controls",exact:true});if(await trigger.count())await trigger.click({force:true});}}catch{/* fixture: ignore */}
 try{const stage=page.getByTestId("speak-stage");if(await stage.count()){const end=stage.getByRole("button",{name:"End call",exact:true});if(await end.count())await end.click({force:true});}
  const floating=page.locator(".speak-float");if(await floating.count()){const summary=floating.locator("details > summary");if(await summary.count())await summary.click({force:true});const end=floating.getByRole("button",{name:"End call",exact:true});if(await end.count())await end.click({force:true});}}catch{/* fixture: ignore */}
 await page.keyboard.press("Escape").catch(()=>{});
 try{const dashboard=page.getByTestId("nav-route-dashboard");if(await dashboard.count())await dashboard.click({force:true});const nexus=page.getByTestId("command-nexus");if(await nexus.count()){await nexus.waitFor({timeout:10000});await nexus.getByRole("heading",{name:"Command Nexus",exact:true}).waitFor({timeout:10000});}}catch{/* fixture: ignore */}
 }}
try{
 const context=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:"block"});await attach(context);const page=await context.newPage();
 await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
 await page.getByTestId("workspace-nav").waitFor({timeout:40000});
 await page.getByTestId("nav-route-dashboard").click();
 await page.getByTestId("command-nexus").waitFor({timeout:40000});
 const contentWidth = (locator) => locator.evaluate(element => {
  const rect=element.getBoundingClientRect(),style=getComputedStyle(element);
  return rect.width-parseFloat(style.borderLeftWidth||"0")-parseFloat(style.borderRightWidth||"0")-parseFloat(style.paddingLeft||"0")-parseFloat(style.paddingRight||"0");
 });
 await runCheck(page,"workspace-sidebar-no-extra-rail-or-duplicate-sections",async()=>{
  const sidebar=page.locator("#workspace-sidebar");
  await sidebar.waitFor({timeout:40000});
  await page.getByTestId("conversation-sections").waitFor({timeout:40000});
  const rect=await sidebar.boundingBox();assert.ok(rect);
  const collapsed=await sidebar.getAttribute("data-collapsed");
  if(collapsed==="true") assert.ok(Math.abs(rect.width-68)<=2,"Collapsed sidebar must be 68px wide");
  else assert.ok(Math.abs(rect.width-240)<=4,"Expanded sidebar must be 240px wide");
  assert.equal(await page.locator("#mind-workspace > .workspace-shortcuts").count(),0,"No standalone 56px shortcut rail may be rendered");
  assert.equal(await sidebar.locator(".workspace-shortcuts-inline").count(),1,"Shortcuts must live inside the sidebar");
  const shortcuts=page.getByRole("navigation",{name:"Workspace shortcuts"});
  assert.equal(await shortcuts.getByRole("button",{name:"Go to Research",exact:true}).count(),0,"Research must not be duplicated in pinned shortcuts");
  assert.equal(await shortcuts.getByRole("button",{name:"Go to Archive",exact:true}).count(),0,"Archive must not be duplicated in pinned shortcuts");
  assert.equal(await page.getByTestId("conversation-sections").locator("details").count(),0,"An empty Archived chats section must not occupy sidebar space");
  return {sidebar240or68:true,no56pxRail:true,shortcutsNested:true,noDuplicateResearch:true,noEmptyArchiveSection:true};
 });
 await runCheck(page,"nexus-owner-overview",async()=>{
  const nexus=page.getByTestId("command-nexus");await nexus.waitFor({timeout:40000});await nexus.getByText("Private account view",{exact:true}).waitFor();await nexus.getByText("Change stream connected",{exact:true}).waitFor({timeout:15000});
  const kpiWidths=await nexus.locator(".nexus-stats > *").evaluateAll(items=>items.map(item=>item.getBoundingClientRect().width));
  assert.equal(kpiWidths.length,4,"The Command Nexus must render four KPI cards");
  assert.ok(kpiWidths.every(width=>width>=215),"KPI cards must not collapse below 215px");
  const operations=nexus.locator(".nexus-operations-row");await operations.waitFor({timeout:10000});
  const chartBox=await operations.locator(".nexus-operations-chart").boundingBox();
  const visibilityBox=await operations.locator(".nexus-operations-visibility").boundingBox();
  assert.ok(chartBox&&visibilityBox);
  const chartRatio=chartBox.width/visibilityBox.width;
  assert.ok(chartRatio>1.3&&chartRatio<1.55,"Operations chart and visibility panel must retain the 7:5 layout");
  const windows=operations.getByRole("group",{name:"Operations time window"});
  assert.equal(await windows.getByRole("button").count(),3,"Operations chart must offer 24h, 12h and 6h windows");
  await windows.getByRole("button",{name:"12h",exact:true}).click();
  assert.equal(await windows.getByRole("button",{name:"12h",exact:true}).getAttribute("aria-pressed"),"true");
  await windows.getByRole("button",{name:"6h",exact:true}).click();
  assert.equal(await windows.getByRole("button",{name:"6h",exact:true}).getAttribute("aria-pressed"),"true");
  await windows.getByRole("button",{name:"24h",exact:true}).click();
  const chartSvg=operations.locator("svg.nexus-operations-svg");
  if(await chartSvg.count()){
    const chartSize=await chartSvg.boundingBox();assert.ok(chartSize);
    await chartSvg.hover({position:{x:chartSize.width/2,y:chartSize.height/2}});
    await page.waitForFunction(()=>document.querySelectorAll(".nexus-operations-svg text").length>=3);
  }
  const visibilityButton=operations.locator(".nexus-operations-visibility button").first();
  const visibilityWorld=(await visibilityButton.locator("span").first().innerText()).trim();
  await visibilityButton.click();
  await nexus.getByRole("heading",{name:visibilityWorld+" World",exact:true}).waitFor({timeout:10000});
  await nexus.getByRole("button",{name:"Nexus",exact:true}).click();
  await nexus.getByRole("heading",{name:"Command Nexus",exact:true}).waitFor();
  assert.equal(await nexus.locator(".nexus-bottom-telemetry > *").count(),5,"Telemetry footer must contain five balanced tiles");
  const scene=nexus.locator(".nexus-scene");await scene.locator("canvas").waitFor();await page.waitForFunction(()=>Number(document.querySelector('[data-testid="nexus-canvas"]')?.dataset.geometryCount)>1);
  await nexus.getByText("Granted pages loaded",{exact:true}).waitFor();
  await page.waitForTimeout(900);await snap(page,"nexus-owner-desktop-overview");
  await runCheck(page,"nexus-owner-evidence-filter-and-search-layout",async()=>{
   const filter=nexus.getByRole("button",{name:"Filter by evidence",exact:true});
   await filter.click();
   const options=nexus.getByRole("listbox",{name:"Evidence states"});
   assert.equal(await options.getByRole("option").count(),6,"The dark evidence menu must expose every filter state");
   await options.getByRole("option",{name:"Attention",exact:true}).click();
   assert.equal((await filter.innerText()).trim(),"Attention");
   await filter.click();await page.keyboard.press("Escape");
   assert.equal(await nexus.getByRole("listbox",{name:"Evidence states"}).count(),0,"Escape must close the evidence menu");
   await filter.click();await nexus.getByRole("option",{name:"All states",exact:true}).click();
   const before=await scene.boundingBox();assert.ok(before);
   const search=nexus.getByRole("textbox",{name:"Search worlds and records"});
   await search.fill("Research");
   await nexus.getByText("Search results",{exact:true}).waitFor({timeout:10000});
   const after=await scene.boundingBox();assert.ok(after);
   assert.equal(Math.round(after.y),Math.round(before.y),"Search results must not push the topology map down the page");
   await search.fill("");
   await nexus.getByRole("button",{name:"2D map",exact:true}).click();
   await page.waitForFunction(()=>new URL(location.href).searchParams.get("nexusMode")==="2d"&&new URL(location.href).searchParams.get("nexusMap")==="2d");
   const twoD=nexus.getByRole("region",{name:"2D Neural Constellation"});
   await twoD.waitFor({timeout:10000});
   assert.equal(await twoD.locator(".nexus-2d-directory").getByRole("button").count(),18,"The selectable 2D map must expose all 18 worlds");
   await nexus.getByRole("button",{name:"3D map",exact:true}).click();
   await page.waitForFunction(()=>new URL(location.href).searchParams.get("nexusMode")==="panels"&&new URL(location.href).searchParams.get("nexusMap")==="3d");
   await scene.locator("canvas").waitFor({timeout:10000});
   const freshnessButton=nexus.getByTestId("nexus-freshness-trigger");
   await freshnessButton.click();
   const freshnessDrawer=nexus.getByRole("region",{name:"Data freshness details"});
   assert.equal(await freshnessDrawer.locator(":scope > div").count(),3,"Freshness drawer must expose account, knowledge and update sources");
   await freshnessButton.click();
   await nexus.getByRole("button",{name:"Review attention records",exact:true}).click();
   assert.equal((await nexus.getByRole("button",{name:"Filter by evidence",exact:true}).innerText()).trim(),"Attention");
   await page.waitForFunction(()=>new URL(location.href).searchParams.get("nexusState")==="attention"&&new URL(location.href).searchParams.get("nexusList")==="records");
   assert.ok(await nexus.getByTestId("nexus-records-table").isVisible(),"Attention review must show actual records, not only world summaries");
   await ensurePanelsMode(nexus);
   await nexus.getByRole("button",{name:"Filter by evidence",exact:true}).click();
   await nexus.getByRole("option",{name:"All states",exact:true}).click();
   return {customDarkFilter:true,allStatesReachable:true,escapeCloses:true,searchKeepsTopologyPosition:true,independent2DMap:true,all18WorldsAccessible:true,returnTo3D:true,threeTileFreshnessDrawer:true,attentionReviewOpensFilteredRecords:true};
  });
  const label=scene.getByTestId("nexus-spatial-node-agents");await label.waitFor();
  const xy=await label.evaluate(el=>({x:Number(el.dataset.nodeX),y:Number(el.dataset.nodeY)}));
  assert.ok(Number.isFinite(xy.x)&&Number.isFinite(xy.y));
  // Click the mesh centre, rather than the projected text button, to exercise raycasting.
  await scene.locator("canvas").click({position:xy});
  await nexus.getByRole("heading",{name:"Agents World",exact:true}).waitFor({timeout:10000});
  await page.waitForTimeout(650);await snap(page,"nexus-owner-agents-world");
  await nexus.getByTestId("nexus-enter-agent:research").click();await nexus.getByRole("heading",{name:"Research agent · fixture World",exact:true}).waitFor();
  await page.waitForTimeout(650);await snap(page,"nexus-owner-research-world");
  await nexus.getByTestId("nexus-enter-run:research-run").click();await nexus.getByRole("heading",{name:"Run · running World",exact:true}).waitFor();
  await nexus.getByRole("progressbar",{name:"Recorded step receipts"}).waitFor();
  await snap(page,"nexus-owner-run-world");
  const controls=nexus.getByTestId("nexus-record-controls");
  const before=reviewed.length;
  await controls.getByRole("button",{name:"Pause run",exact:true}).click();
  assert.equal(reviewed.length,before);await controls.getByRole("button",{name:"Confirm command",exact:true}).click();
  await nexus.getByText("Pause run · acknowledged",{exact:true}).waitFor({timeout:15000});
  await nexus.getByRole("heading",{name:"Run · paused World",exact:true}).waitFor({timeout:15000});
  return {raycastClick:true,ownerPrivate:true,stepReceipts:true,commandReview:true,acknowledgedPause:true};
 });
 await runCheck(page,"nexus-owner-kpi-row-precedes-topology",async()=>{
  const nexus=page.getByTestId("command-nexus");
  const frame=nexus.locator(".nexus-frame");
  const kpi=frame.locator(":scope > .nexus-kpi-toolbar");
  const stats=frame.locator(":scope > .nexus-stats");
  const grid=frame.locator(":scope > .nexus-grid");
  assert.equal(await kpi.count(),1,"Operational KPI controls must span the full dashboard width");
  assert.equal(await stats.count(),1,"The four KPI cards must be a full-width dashboard row");
  const order=await frame.evaluate(el=>{const k=el.querySelector(".nexus-kpi-toolbar"),s=el.querySelector(".nexus-stats"),g=el.querySelector(".nexus-grid");return {kpiOutsideGrid:!!k&&!k.closest(".nexus-grid"),statsOutsideGrid:!!s&&!s.closest(".nexus-grid"),kpiBeforeGrid:!!(k&&g&&(k.compareDocumentPosition(g)&Node.DOCUMENT_POSITION_FOLLOWING)),statsBeforeGrid:!!(s&&g&&(s.compareDocumentPosition(g)&Node.DOCUMENT_POSITION_FOLLOWING)),frameWidth:el.getBoundingClientRect().width,statsWidth:s?.getBoundingClientRect().width??0};});
  assert.ok(order.kpiOutsideGrid&&order.statsOutsideGrid&&order.kpiBeforeGrid&&order.statsBeforeGrid,"KPI rows must precede and span beyond the topology/inspector grid");
  assert.ok(order.statsWidth>=await contentWidth(frame)-2,"KPI row must fill the dashboard content width after the frame's 20px gutters.");
  const cards=stats.locator(":scope > .nexus-stat");
  assert.equal(await cards.count(),4,"The dashboard must show four KPI cards");
  const metrics=await cards.evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {width:r.width,height:r.height,top:r.top};}));
  assert.ok(metrics.every(item=>item.width>=215),"KPI cards must retain at least 215px width at desktop size");
  assert.ok(metrics.every(item=>Math.abs(item.height-metrics[0].height)<=1),"KPI cards must have a uniform height");
  assert.ok(metrics.every(item=>Math.abs(item.top-metrics[0].top)<=1),"All four KPI cards must share the same desktop row");
  return {kpiCards:4,minimumWidth:215,uniformHeight:true,kpiRowFullWidth:true,kpiRowBeforeTopology:true};
 });
 await runCheck(page,"nexus-owner-operations-row-full-width",async()=>{
  const nexus=page.getByTestId("command-nexus");
  const row=nexus.locator(".nexus-operations-row");
   const geometry=await row.evaluate(el=>{const chart=el.querySelector(".nexus-operations-chart"),visibility=el.querySelector(".nexus-operations-visibility");return {rowWidth:el.getBoundingClientRect().width,chartWidth:chart?.getBoundingClientRect().width??0,visibilityWidth:visibility?.getBoundingClientRect().width??0};});
   assert.ok(geometry.rowWidth>=await contentWidth(nexus.locator(".nexus-frame"))-2,"Operations and visibility must span the dashboard content width, excluding the frame gutters.");
  assert.ok(geometry.chartWidth>geometry.visibilityWidth,"The 12-column operations row must allocate 7 columns to the chart and 5 to visibility");
  assert.ok(geometry.chartWidth/geometry.rowWidth>.52&&geometry.chartWidth/geometry.rowWidth<.65,"The chart must occupy approximately seven of twelve columns");
  const telemetry=nexus.locator(".nexus-bottom-telemetry");
  assert.ok((await telemetry.boundingBox()).width>=await contentWidth(nexus.locator(".nexus-frame"))-2,"Bottom telemetry cards must also span the dashboard content width.");
  return {operationsFullWidth:true,sevenFiveSplit:true,bottomTelemetryFullWidth:true};
 });
 await runCheck(page,"nexus-owner-worlds-list-table",async()=>{
  const nexus=page.getByTestId("command-nexus");
  await nexus.getByRole("button",{name:"Nexus",exact:true}).click();
  await nexus.getByRole("heading",{name:"Command Nexus",exact:true}).waitFor();
  const modeToggle=nexus.getByRole("button",{name:/^(List mode|Panels mode)$/});
  if(await modeToggle.getAttribute("aria-pressed")!=="true") await nexus.getByRole("button",{name:"List mode"}).click();
  const listTabs=nexus.getByRole("group",{name:"List content"});
  await listTabs.getByRole("button",{name:"Worlds",exact:true}).click();
  await page.waitForFunction(()=>new URL(location.href).searchParams.get("nexusList")==="worlds");
  const table=nexus.getByTestId("nexus-worlds-table");
  await table.waitFor({timeout:10000});

  assert.ok((await nexus.locator(".nexus-record-panel").boundingBox()).width>=await contentWidth(nexus.locator(".nexus-frame"))-2,"Explore Worlds must span the dashboard content width, excluding the frame's gutters.");
  assert.equal(await table.locator("tbody tr").count(),18,"Explore Worlds must list all 18 worlds");
  assert.equal(await table.locator("thead th").count(),9,"World telemetry table must expose all nine operational columns");
  assert.equal(await table.getByText("Not measured",{exact:true}).count(),18,"Latency must remain explicitly unmeasured instead of fabricated");
  assert.equal((await table.locator("thead th").nth(4).innerText()).trim(),"Records · 24h","Column five must be Records · 24h");
  assert.equal((await table.locator("thead th").nth(5).innerText()).trim(),"Evidence sources","Column six must identify evidence sources");
  assert.equal(await table.getByText("Ring 2 · Cognitive",{exact:true}).count(),6);
  assert.equal(await table.getByText("Ring 2 · Cognitive",{exact:true}).count(),6);
  assert.equal(await table.getByText("Ring 3 · Edge",{exact:true}).count(),6);
  await table.getByTestId("nexus-enter-knowledge").click();
  await nexus.getByRole("heading",{name:"Knowledge World",exact:true}).waitFor();
  await ensurePanelsMode(nexus);
   const supportToggle=nexus.locator(".nexus-support-toggle");
   if(await supportToggle.getAttribute("aria-expanded")!=="true") await supportToggle.click();
   const inspector=nexus.getByTestId("nexus-world-inspector-metrics");
   await inspector.scrollIntoViewIfNeeded();
  await inspector.waitFor({timeout:10000});
  assert.equal(await inspector.locator(".nexus-inspector-metric").count(),6,"The live Node Inspector must expose six evidence-backed metrics");
  assert.equal(await inspector.getByText("Ring 1 · Core",{exact:true}).count(),1,"Knowledge must retain its Ring 1 · Core classification from the supplied 18-world topology");
  assert.equal(await inspector.getByText("Not measured",{exact:true}).count(),1,"Unavailable latency must be explicit, never fabricated");
  await nexus.getByRole("button",{name:"Nexus",exact:true}).click();
  await nexus.getByRole("heading",{name:"Command Nexus",exact:true}).waitFor();
  await ensurePanelsMode(nexus);
  await nexus.getByRole("button",{name:"2D map",exact:true}).click();
  const map2d=nexus.getByTestId("nexus-2d-map");
  const ringFocus=map2d.getByRole("group",{name:"Ring focus"});
  assert.equal(await ringFocus.getByRole("button").count(),4);
  await ringFocus.getByRole("button",{name:"Cognitive",exact:true}).click();
  assert.equal(await map2d.getAttribute("data-ring-focus"),"2");
  const directory=nexus.locator(".nexus-2d-directory");
  assert.equal(await directory.getByRole("button").count(),6,"Ring focus must isolate its six worlds in the directory");
  await ringFocus.getByRole("button",{name:"All",exact:true}).click();
  assert.equal(await directory.getByRole("button").count(),18,"All rings must restore all 18 world shortcuts");
  const zoomBefore=Number(await map2d.getAttribute("data-zoom"));
  await map2d.getByRole("button",{name:"Zoom in"}).click();
  assert.ok(Number(await map2d.getAttribute("data-zoom"))>zoomBefore,"Zoom in must change the canvas scale");
  const canvas=map2d.locator("canvas");
  const canvasBox=await canvas.boundingBox();assert.ok(canvasBox);
  const panBefore=Number(await map2d.getAttribute("data-pan-x"));
  await page.mouse.move(canvasBox.x+canvasBox.width*.35,canvasBox.y+canvasBox.height*.5);
  await page.mouse.down();
  await page.mouse.move(canvasBox.x+canvasBox.width*.45,canvasBox.y+canvasBox.height*.58,{steps:4});
  await page.mouse.up();
  await page.waitForFunction(before=>Number(document.querySelector('[data-testid="nexus-2d-map"]')?.getAttribute("data-pan-x"))!==before,panBefore);
  const wheelZoomBefore=Number(await map2d.getAttribute("data-zoom"));
  await canvas.hover();
  await page.mouse.wheel(0,-120);
  await page.waitForFunction(before=>Number(document.querySelector('[data-testid="nexus-2d-map"]')?.getAttribute("data-zoom"))>before,wheelZoomBefore);
  await map2d.getByRole("button",{name:"Fit",exact:true}).click();
  assert.equal(await map2d.getAttribute("data-zoom"),"1.00","Fit must restore the default canvas scale");
  assert.equal(await map2d.getAttribute("data-pan-x"),"0.0","Fit must reset horizontal pan");
  assert.equal(await map2d.getAttribute("data-pan-y"),"0.0","Fit must reset vertical pan");
  await directory.getByTestId("nexus-enter-knowledge").focus();
  const previewMetrics=nexus.getByTestId("nexus-preview-metrics");
  await previewMetrics.waitFor({timeout:10000});
  assert.equal(await previewMetrics.locator(".nexus-inspector-metric").count(),6,"Canvas hover preview must expose the same live inspector metrics");
  assert.equal(await previewMetrics.getByText("Ring 1 · Core",{exact:true}).count(),1,"Knowledge hover preview must retain its Ring 1 · Core topology classification");
  await nexus.getByRole("button",{name:"Close node preview",exact:true}).click();
   await nexus.getByRole("button",{name:"3D map",exact:true}).click();
   await nexus.locator(".nexus-scene").waitFor({timeout:15000});
  return {worldsListMode:true,all18WorldsVisible:true,worldRowsNavigate:true,liveNodeInspector:true,canvasHoverPreview:true};
 });
 await runCheck(page,"nexus-owner-live-standby-pauses-automatic-refresh",async()=>{
  const nexus=page.getByTestId("command-nexus");
  await page.waitForFunction(()=>{
   const button=[...document.querySelectorAll('[data-testid="command-nexus"] button')].find(item=>item.textContent?.trim()==="Refresh");
   return Boolean(button&&!button.disabled);
  },{timeout:10000});
  const mode=nexus.getByRole("group",{name:"Dashboard telemetry mode"});
  const before=healthReads;
  const streamClosedBefore=await page.evaluate(()=>window.__nexusStreamClosed||0);
  await mode.getByRole("button",{name:"Standby",exact:true}).click();
  await page.waitForFunction(()=>new URL(location.href).searchParams.get("nexusTelemetry")==="standby");
  await nexus.getByText("Standby · updates paused",{exact:true}).waitFor({timeout:10000});
  await page.waitForFunction(before=>window.__nexusStreamClosed>before,streamClosedBefore);
  await page.waitForTimeout(6500);
  assert.equal(healthReads,before,"Standby must stop automatic owner-health refreshes");
  const streamOpenBefore=await page.evaluate(()=>window.__nexusStreamOpen||0);
  const resumed=page.waitForResponse(response=>{const url=new URL(response.url());return url.pathname==="/api/mind/dashboard/health"&&!url.searchParams.has("watch")&&response.request().method()==="GET";},{timeout:15000});
  await mode.getByRole("button",{name:"Live",exact:true}).click();
  await page.waitForFunction(()=>!new URL(location.href).searchParams.has("nexusTelemetry"));
  await resumed;
  await nexus.getByText("Change stream connected",{exact:true}).waitFor({timeout:15000});
  await page.waitForFunction(before=>window.__nexusStreamOpen>before,streamOpenBefore);
  assert.ok(healthReads>before,"Live must resume owner-health refreshes");
  return {standbyPausesPolling:true,standbyClosesStream:true,liveResumesPolling:true,liveReopensStream:true,urlState:true};
 });
 await runCheck(page,"nexus-owner-spotlight-indexes-all-worlds",async()=>{
  const search=page.getByRole("combobox",{name:"Search",exact:true});
  await search.click();
  await search.fill("");
  const palette=page.getByRole("listbox",{name:"Spotlight search results"});
  await palette.waitFor({timeout:10000});
  await palette.getByLabel("Filter").selectOption("dashboard");
  const rect=await palette.boundingBox(),viewport=page.viewportSize();assert.ok(rect&&viewport);
  assert.ok(Math.abs(rect.width-560)<=16,"Spotlight should remain approximately 560px wide, allowing for border/scrollbar chrome");
  assert.ok(Math.abs((rect.x+rect.width/2)-viewport.width/2)<2,"Spotlight should be horizontally centered");
  for(const {name} of NEXUS_WORLDS){
   await search.fill(name);
   const match=palette.getByRole("option").filter({hasText:name});
   await match.first().waitFor({timeout:10000});
   assert.ok(await match.count()>=1,"Spotlight must return the indexed world: "+name);
   const label=match.first().locator("span").first();
   assert.equal((await label.innerText()).trim(),name,"Spotlight must visibly name the world: "+name);
   const labelColor=await label.evaluate(el=>getComputedStyle(el).color);
   assert.notEqual(labelColor,"rgba(0, 0, 0, 0)","Spotlight world labels must not be transparent");
   assert.notEqual(labelColor,"rgb(0, 0, 0)","Spotlight world labels must contrast against the dark palette");
  }
  await search.fill("Knowledge");
  const world=palette.getByRole("option").filter({hasText:"Knowledge"}).first();
  await world.waitFor({timeout:10000});
  await world.click();
  const nexus=page.getByTestId("command-nexus");
  await nexus.getByRole("heading",{name:"Knowledge World",exact:true}).waitFor({timeout:10000});
  return {spotlightCentered560px:true,all18DashboardWorldsIndexed:true,worldJumpWorks:true};
 });
 await runCheck(page,"nexus-owner-controls-bento-budget-and-emergency-route",async()=>{
  const nexus=page.getByTestId("command-nexus");
  await page.getByRole("button",{name:"Go to Home",exact:true}).click();
  await page.getByRole("button",{name:"Open controls",exact:true}).click();
  const menu=page.getByTestId("controls-menu");await menu.waitFor({timeout:10000});
   await page.waitForFunction(()=>{const card=document.querySelector("[data-testid=controls-menu]");return !!card&&card.getAnimations().every(animation=>animation.playState==="finished");});
  const dimensions=await menu.evaluate(el=>{const header=document.querySelector(".topbar"),shelf=el.querySelector(".controls-shelf");return {height:el.getBoundingClientRect().height,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight,overflowY:getComputedStyle(el).overflowY,top:el.getBoundingClientRect().top,headerBottom:header?.getBoundingClientRect().bottom??0,gridColumns:shelf?getComputedStyle(shelf).gridTemplateColumns:"missing",tiles:shelf?.querySelectorAll(":scope > [data-menu-cluster]").length??0};});
  console.log("CONTROLS_BENTO_LAYOUT",JSON.stringify(dimensions));
   const headerGap=dimensions.top-dimensions.headerBottom;
   assert.ok(Math.abs(headerGap-8)<=2,`Controls Bento must sit 8px below the header (actual gap ${headerGap.toFixed(1)}px; top ${dimensions.top.toFixed(1)}px; header bottom ${dimensions.headerBottom.toFixed(1)}px)`);
  assert.ok(dimensions.height<=440,"Controls Bento must stay within 440px");
  assert.equal(dimensions.overflowY,"auto","Controls Bento must expose an internal scroll region when its content exceeds the 440px cap");
  assert.ok(dimensions.scrollHeight>dimensions.clientHeight,"The bounded Controls Bento must preserve access to overflowing controls");
  await menu.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  assert.ok(await menu.evaluate(el=>el.scrollTop>0),"The Controls Bento must scroll internally to its final control group");
  const emergencyEntry=menu.getByRole("button",{name:"Open Emergency Stop confirmation",exact:true});
  await emergencyEntry.scrollIntoViewIfNeeded();
  assert.ok(await emergencyEntry.isVisible(),"Emergency Stop confirmation must remain reachable inside the scrollable Controls Bento");
  await menu.getByRole("button",{name:/Dashboard.*Fleet graph/}).click();
  await page.waitForFunction(()=>new URL(location.href).searchParams.get("section")==="dashboard",undefined,{timeout:10000});
  await nexus.getByRole("heading",{name:"Command Nexus",exact:true}).waitFor({timeout:10000});
  const supportToggle=nexus.locator(".nexus-support-toggle");
  if(await supportToggle.getAttribute("aria-expanded")!=="true") await supportToggle.click();
  await page.getByRole("button",{name:"Open controls",exact:true}).click();
  const compactMenu=page.getByTestId("controls-menu");await compactMenu.waitFor({timeout:10000});
  const panel=compactMenu.getByTestId("nexus-persistence-controls");
  await panel.getByText("ENABLED",{exact:true}).waitFor({timeout:10000});
  const compactPreferences=compactMenu.getByTestId("nexus-persistence-controls");
  const fullPreferences=nexus.getByTestId("nexus-persistence-controls");
  await fullPreferences.getByText("REQUESTS ENABLED",{exact:true}).waitFor({timeout:10000});
  const fullSlider=nexus.getByTestId("financial-daily-budget-slider");
  await fullSlider.locator("output").waitFor({timeout:10000});
  assert.equal((await fullSlider.locator("output").innerText()).trim(),"$25","The dashboard budget policy must load before the compact save");
  await compactPreferences.getByLabel("Persistence check-in cadence").selectOption("15m");
  assert.equal(await fullPreferences.getByLabel("Persistence check-in cadence").inputValue(),"15m","Cadence preference must synchronize between the two controls surfaces");
  await compactPreferences.getByLabel("Persistence duration limit").selectOption("2");
  assert.equal(await fullPreferences.getByLabel("Persistence duration limit").inputValue(),"2","Duration preference must synchronize between the two controls surfaces");
  const slider=compactMenu.getByTestId("financial-daily-budget-slider");await slider.waitFor({timeout:10000});
  assert.match((await slider.locator("output").innerText()).trim(),/^\$25(?:\.0+)?$/);
  assert.equal(await compactMenu.getByRole("checkbox",{name:"Enforce this daily budget before provider dispatch"}).isChecked(),true);
  const range=slider.locator('input[type="range"]');
  await range.evaluate(el=>{const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;setter.call(el,"40");el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));});
  assert.equal((await slider.locator("output").innerText()).trim(),"$40");
  const saved=page.waitForResponse(response=>{const url=new URL(response.url());return url.pathname==="/api/mind/dispatch-policy"&&url.searchParams.get("section")==="financial"&&response.request().method()==="POST";},{timeout:10000});
  await slider.getByRole("button",{name:"Save maximum budget cap",exact:true}).click();
  await saved;
  assert.equal(financialPolicy.dailyLimitMicros,40_000_000,"The daily budget cap must persist to the account policy");
  await page.waitForFunction(()=>[...document.querySelectorAll('[data-testid="financial-daily-budget-slider"] output')].some(output=>output.textContent?.trim()==="$40"));
  assert.equal((await fullSlider.locator("output").innerText()).trim(),"$40","The dashboard and global Controls Bento must stay in sync");
  const pauseResponse=page.waitForResponse(response=>new URL(response.url()).pathname==="/api/mind/dispatch-policy"&&response.request().method()==="POST",{timeout:10000});
  await compactMenu.getByRole("button",{name:"Pause",exact:true}).click();
  await pauseResponse;
  assert.equal(dispatchPolicy.paused,true,"Pause must update the durable account dispatch policy");
  await nexus.getByTestId("nexus-persistence-controls").getByText("REQUESTS PAUSED",{exact:true}).waitFor({timeout:10000});
  const resumeResponse=page.waitForResponse(response=>new URL(response.url()).pathname==="/api/mind/dispatch-policy"&&response.request().method()==="POST",{timeout:10000});
  await compactMenu.getByRole("button",{name:"Resume",exact:true}).click();
  await resumeResponse;
  assert.equal(dispatchPolicy.paused,false,"Resume must clear the durable account dispatch pause");
  await nexus.getByTestId("nexus-persistence-controls").getByText("REQUESTS ENABLED",{exact:true}).waitFor({timeout:10000});
  const afterPolicy=await compactMenu.evaluate(el=>({height:el.getBoundingClientRect().height,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight,overflowY:getComputedStyle(el).overflowY}));
  assert.ok(afterPolicy.height<=440&&afterPolicy.overflowY==="auto","Controls Bento must retain its bounded internal scroll region after policy updates");
  await compactMenu.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  assert.ok(await compactMenu.evaluate(el=>el.scrollTop>0),"The updated Controls Bento must keep lower controls reachable");
  await compactMenu.getByRole("button",{name:"Open Emergency Stop confirmation",exact:true}).click();
  const emergency=nexus.getByTestId("nexus-emergency-control");await emergency.waitFor({timeout:10000});
  await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==="Emergency stop");
   await page.keyboard.press("Escape");
   await compactMenu.waitFor({state:"detached",timeout:10000});
  await nexus.getByRole("textbox",{name:"Search worlds and records"}).fill("Research run");
  await nexus.getByTestId("nexus-enter-run:research-run").click();
  await nexus.getByRole("heading",{name:"Run · paused World",exact:true}).waitFor({timeout:10000});
  return {globalControlsBento:true,boundedScrollable440pxBento:true,fleetGraphNavigation:true,durableDailyBudgetLoaded:true,policyEnforcementToggle:true,budgetCapSavedToAccountPolicy:true,instancesStayInSync:true,durablePauseResume:true,persistenceSurfacesStayInSync:true,cadenceAndDurationPreferencesSync:true,emergencyStopConfirmationFocused:true,noStopTriggered:true};
 });
 await runCheck(page,"nexus-owner-minimized-speak-avoids-telemetry",async()=>{
  const nexus=page.getByTestId("command-nexus");
  await page.getByTestId("nav-route-dashboard").click();
  await nexus.locator(".nexus-bottom-telemetry").waitFor({timeout:10000});
  await page.getByRole("button",{name:"Speak",exact:true}).first().click();
  await page.getByTestId("speak-stage").waitFor({timeout:10000});
  await page.getByRole("button",{name:"Minimize Speak",exact:true}).click();
  const floating=page.locator(".speak-float");await floating.waitFor({timeout:10000});
  const rect=await floating.boundingBox(),viewport=page.viewportSize();assert.ok(rect&&viewport);
  assert.ok(rect.width<=260&&Math.abs(rect.height-44)<=2,"Minimized Speak must remain a compact 260 by 44 pill");
  assert.ok(viewport.height-(rect.y+rect.height)>120,"Minimized Speak must sit above the dashboard telemetry footer");
  assert.ok(Math.abs((rect.x+rect.width/2)-viewport.width/2)<20,"Minimized Speak must be centered at the bottom of the viewport");
  const telemetry=await nexus.locator(".nexus-bottom-telemetry").boundingBox();
  if(telemetry&&telemetry.y<viewport.height) assert.ok(rect.y+rect.height<=telemetry.y||rect.y>=telemetry.y+telemetry.height,"Minimized Speak must not overlap telemetry cards");
  await floating.locator("details > summary").click();
  await floating.getByRole("button",{name:"End call",exact:true}).click();
  await nexus.waitFor();
  return {compactCenteredSpeakPill:true,callCanEnd:true};
 });
 await runCheck(page,"nexus-owner-instant-update",async()=>{
  const nexus=page.getByTestId("command-nexus");
  await nexus.getByRole("textbox",{name:"Search worlds and records"}).fill("Research run");
  await nexus.getByTestId("nexus-enter-run:research-run").click();
  await nexus.getByRole("heading",{name:"Run · paused World",exact:true}).waitFor({timeout:10000});
  const before=healthReads;run.state="queued";revision="c".repeat(64);
  await page.waitForFunction(()=>typeof window.__nexusPush==="function",undefined,{timeout:15000});
  assert.equal(await page.evaluate(()=>window.__nexusPush?.()),true,"Synthetic stream must still be open");
  await nexus.getByRole("heading",{name:"Run · queued World",exact:true}).waitFor({timeout:12000});
  assert.ok(healthReads>before);return {changeNotification:true,withoutManualRefresh:true};
 });
 await runCheck(page,"nexus-owner-retained-search",async()=>{
  const nexus=page.getByTestId("command-nexus");assert.ok(!response().inventory.records.some(r=>r.id==="chat:archive-only"));
  await nexus.getByRole("textbox",{name:"Search worlds and records"}).fill("Archive-only record");
  await nexus.getByText("1 retained saved-metadata matches · private bodies excluded",{exact:true}).waitFor({timeout:15000});
  await nexus.getByTestId("nexus-enter-chat:archive-only").click();
  await nexus.getByRole("heading",{name:"Archive-only record · fixture World",exact:true}).waitFor({timeout:15000});
  assert.equal(await nexus.getByText("PRIVATE_FIXTURE_MESSAGE_NOT_FOR_DASHBOARD",{exact:true}).count(),0);
  return {olderMetadataFound:true,privateBodyExcluded:true};
 });
 await runCheck(page,"nexus-owner-provider-control",async()=>{
  const nexus=page.getByTestId("command-nexus");await nexus.getByRole("textbox",{name:"Search worlds and records"}).fill("Provider request policy");
  await nexus.getByTestId("nexus-enter-finance:dispatch").click();
  const control=nexus.getByTestId("nexus-record-controls"),before=reviewed.length;
  await control.getByRole("button",{name:"Pause provider requests",exact:true}).click();assert.equal(reviewed.length,before);
  await control.getByRole("button",{name:"Confirm command",exact:true}).click();
  await nexus.getByText("Pause provider requests · acknowledged",{exact:true}).waitFor({timeout:15000});
  return {ownerReviewed:true,nativePolicyFixtureAcknowledged:true};
 });
 await runCheck(page,"nexus-owner-persistence-policy",async()=>{
  const nexus=page.getByTestId("command-nexus"),panel=nexus.getByTestId("nexus-persistence-controls");
  await panel.getByText("REQUESTS ENABLED",{exact:true}).waitFor({timeout:15000});
  await panel.getByText("7 / 1000 provider requests reserved today · durable account policy",{exact:true}).waitFor();
  await panel.getByRole("button",{name:"Pause provider requests",exact:true}).click();
  await panel.getByText("REQUESTS PAUSED",{exact:true}).waitFor({timeout:15000});
  assert.equal(dispatchPolicy.paused,true);
  await panel.getByRole("button",{name:"Resume provider requests",exact:true}).click();
  await panel.getByText("REQUESTS ENABLED",{exact:true}).waitFor({timeout:15000});
  assert.equal(dispatchPolicy.paused,false);
  return {ownerPolicyReadback:true,revisionChecked:true,pauseAndResumeConfirmed:true,noExternalProviderCall:true};
 });
 await runCheck(page,"nexus-owner-automation-draft",async()=>{
  const nexus=page.getByTestId("command-nexus");
  await nexus.getByRole("textbox",{name:"Search worlds and records"}).fill("Research agent");
  await nexus.getByTestId("nexus-enter-agent:research").click();
  await nexus.getByRole("heading",{name:"Research agent · fixture World",exact:true}).waitFor();
  const control=nexus.getByTestId("nexus-record-controls"),before=reviewed.length;
  await control.getByRole("button",{name:"Create automation draft",exact:true}).click();
  assert.equal(reviewed.length,before);
  await control.getByRole("textbox",{name:"Automation name"}).fill("Fixture review");
  await control.getByRole("spinbutton",{name:"Automation interval"}).fill("60");
  await control.getByRole("textbox",{name:"Task instruction"}).fill("List projects");
  await control.getByRole("button",{name:"Confirm command",exact:true}).click();
  await nexus.getByText("Create automation draft · acknowledged",{exact:true}).waitFor({timeout:15000});
  assert.equal(workspace.schedules.find(s=>s.id==="draft-created").enabled,false);
  assert.equal(reviewed.length,before+1);
  return {reviewedDraft:true,disabled:true};
 });
 await runCheck(page,"nexus-owner-world-gallery",async()=>{
  const nexus=page.getByTestId("command-nexus"),screenshots=[];
  for(const {id,name} of NEXUS_WORLDS){
   if(await nexus.getByRole("button",{name:"Nexus",exact:true}).isVisible())await nexus.getByRole("button",{name:"Nexus",exact:true}).click();
   await nexus.getByRole("textbox",{name:"Search worlds and records"}).fill(name);
   await nexus.getByTestId("nexus-enter-"+id).click();
   await nexus.getByRole("heading",{name:name+" World",exact:true}).waitFor();
   await page.waitForFunction(()=>{const el=document.querySelector("[data-testid=command-nexus] .nexus-scene");return el?.getAttribute("data-nexus-state")==="ready"&&Number(el.querySelector("[data-testid=nexus-canvas]")?.dataset.geometryCount)>0;},undefined,{timeout:15000});
   await page.waitForTimeout(450);
   const file="nexus-owner-world-"+id;await snapTop(page,file);screenshots.push(file+".png");
  }
  assert.equal(screenshots.length,18);return {screenshots,allEighteenWorlds:true};
 });
 await runCheck(page,"nexus-owner-multidimensional-analytics",async()=>{
  const nexus=page.getByTestId("command-nexus"),mode=nexus.getByRole("group",{name:"Dashboard mode"});
  await nexus.getByRole("button",{name:"Nexus",exact:true}).click();
  const started=Date.now();await mode.getByRole("button",{name:"Analytics",exact:true}).click();
  const analytics=nexus.getByTestId("nexus-analytics");await analytics.waitFor({timeout:15000});const analyticsModeMs=Date.now()-started;
  assert.equal(await analytics.getByRole("navigation",{name:"Analytical domains"}).getByRole("button").count(),10);
  await analytics.getByTestId("nexus-metric-model.receipts").getByText("2",{exact:true}).waitFor({timeout:10000});
  await snapTop(page,"nexus-analytics-desktop-overview");
  await analytics.getByTestId("nexus-dimension-D2").click();
  await analytics.getByTestId("nexus-metric-performance.p95").getByText("Unmeasured",{exact:true}).waitFor();
  await snapTop(page,"nexus-analytics-performance");
  await analytics.getByTestId("nexus-dimension-D9").click();
  await analytics.getByTestId("nexus-metric-economics.input").getByText("42 tokens",{exact:true}).waitFor();
  await analytics.getByRole("combobox",{name:"Analysis provider"}).selectOption("fixture-b");
  await analytics.getByTestId("nexus-metric-economics.input").getByText("0 tokens",{exact:true}).waitFor();
  await analytics.getByRole("combobox",{name:"Analysis time window"}).selectOption("1");
  await analytics.getByTestId("nexus-metric-economics.input").getByText("—",{exact:true}).waitFor();
  await analytics.getByRole("button",{name:"Clear filters",exact:true}).click();
  await analytics.getByRole("combobox",{name:"Compare with world"}).selectOption("finance");
  await analytics.getByText("Same metric, unit and event window",{exact:false}).waitFor();
  await snapTop(page,"nexus-analytics-economics");
  await analytics.locator(".nxa-matrix-shell > summary").click();
  const matrix=analytics.getByTestId("nexus-cross-matrix");await matrix.waitFor();await matrix.getByRole("region",{name:"Cross-dimensional values"}).waitFor();
  await matrix.getByRole("img",{name:"Two-feature scatter plot of measured values"}).waitFor();
  await matrix.scrollIntoViewIfNeeded();await snap(page,"nexus-analytics-matrix");
  await analytics.getByRole("combobox",{name:"Dependency starting entity"}).selectOption("agent:research");
  await analytics.getByText("Owns run",{exact:true}).first().waitFor();
  await analytics.locator(".nxa-findings article").filter({hasText:"Older workstation · fixture"}).getByText("Stale device heartbeat",{exact:true}).waitFor();
  await analytics.getByRole("combobox",{name:"Analysis agent"}).selectOption("research");
  await analytics.getByTestId("nexus-metric-economics.input").getByText("42 tokens",{exact:true}).waitFor();
  await mode.getByRole("button",{name:"Spatial",exact:true}).click();
  await nexus.locator(".nexus-scene").waitFor({timeout:15000});
  await nexus.getByText("Analytical entity filters are linked to the spatial scene.",{exact:false}).waitFor();
  await nexus.getByRole("button",{name:"Clear entity filters",exact:true}).click();
  await mode.getByRole("button",{name:"Analytics",exact:true}).click();
  await analytics.waitFor();
  await analytics.getByRole("combobox",{name:"Dependency starting entity"}).selectOption("agent:research");
  await analytics.getByText("Owns run",{exact:true}).first().waitFor();
  await analytics.locator(".nxa-lower").scrollIntoViewIfNeeded();await snap(page,"nexus-analytics-dependencies");
  await mode.getByRole("button",{name:"Spatial",exact:true}).click();
  return {tenDomains:true,measuredTokenZero:true,windowFilter:true,worldComparison:true,dependencyTrace:true,crossDomainMatrix:true,rawProjection:true,linkedSpatial:true,noExternalCalls:true,analyticsModeMs,measurement:"Synthetic headless Chromium click to visible analytics panel; not physical-device latency"};
 });
 await runCheck(page,"nexus-owner-safety",async()=>{
  const nexus=page.getByTestId("command-nexus");
  await nexus.getByRole("button",{name:"Safety",exact:true}).click();
  const control=nexus.getByTestId("nexus-emergency-control");await control.getByRole("button",{name:"Emergency stop",exact:true}).click();
  const before=reviewed.length;await control.getByRole("button",{name:"Confirm stop",exact:true}).click();
  await control.getByText("Engaged",{exact:true}).waitFor({timeout:12000});assert.equal(reviewed.length,before+1);
  await snap(page,"nexus-owner-emergency-control");return {confirmedStop:true,syntheticBackend:true};
 });
 await runCheck(page,"nexus-owner-analytics-account-isolation",async()=>{
  const nexus=page.getByTestId("command-nexus");
  if(await nexus.getByRole("button",{name:"Nexus",exact:true}).isVisible())await nexus.getByRole("button",{name:"Nexus",exact:true}).click();
  await nexus.getByRole("group",{name:"Dashboard mode"}).getByRole("button",{name:"Analytics",exact:true}).click();
  await nexus.getByTestId("nexus-analytics").waitFor();
  healthOwner="foreign-fixture-owner";
  try{
   await nexus.getByRole("button",{name:"Refresh",exact:true}).click();
   await nexus.getByRole("alert").filter({hasText:"Private sources were cleared after an account verification mismatch."}).waitFor({timeout:20000});
   assert.equal(await nexus.getByTestId("nexus-analytics").count(),0);
   assert.equal(await nexus.getByRole("group",{name:"Dashboard mode"}).count(),0);
   assert.equal(await nexus.getByText("Research agent · fixture",{exact:true}).count(),0);
   await snapTop(page,"nexus-analytics-account-mismatch");
  }finally{healthOwner=owner;}
  await nexus.getByRole("button",{name:"Recheck account",exact:true}).click();
  await nexus.getByText("Private account view",{exact:true}).waitFor({timeout:20000});
  await nexus.getByRole("group",{name:"Dashboard mode"}).getByRole("button",{name:"Analytics",exact:true}).click();
  await nexus.getByTestId("nexus-analytics").waitFor();
  await nexus.getByRole("group",{name:"Dashboard mode"}).getByRole("button",{name:"Spatial",exact:true}).click();
  return {foreignOwnerRejected:true,privateAnalyticsCleared:true,verifiedOwnerRecovered:true};
 });
 await context.close();
 const mobile=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1,serviceWorkers:"block"});await attach(mobile);
 const phone=await mobile.newPage();await phone.goto(origin+"/dashboard",{waitUntil:"domcontentloaded"});
 await runCheck(phone,"nexus-owner-mobile",async()=>{
  const nexus=phone.getByTestId("command-nexus");await nexus.waitFor({timeout:40000});await nexus.getByText("Private account view",{exact:true}).waitFor();
  const scene=nexus.locator(".nexus-scene");await scene.getByTestId("nexus-spatial-node-agents").waitFor({state:"visible",timeout:20000});
  await phone.waitForTimeout(650);await snap(phone,"nexus-owner-mobile-overview");
  await scene.getByTestId("nexus-spatial-node-agents").tap();await nexus.getByRole("heading",{name:"Agents World",exact:true}).waitFor();
  await phone.waitForTimeout(650);await snap(phone,"nexus-owner-mobile-world");
  assert.ok(await nexus.getByTestId("nexus-back").isVisible());await nexus.getByTestId("nexus-back").tap();await nexus.getByRole("heading",{name:"Command Nexus",exact:true}).waitFor();
  await nexus.getByRole("group",{name:"Dashboard mode"}).getByRole("button",{name:"Analytics",exact:true}).tap();
  const analytics=nexus.getByTestId("nexus-analytics");await analytics.waitFor({timeout:15000});
  await analytics.getByTestId("nexus-dimension-D9").tap();await analytics.getByTestId("nexus-metric-economics.input").getByText("42 tokens",{exact:true}).waitFor();
  await snapTop(phone,"nexus-analytics-mobile");
  assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
  await nexus.getByRole("group",{name:"Dashboard mode"}).getByRole("button",{name:"Spatial",exact:true}).tap();await nexus.locator(".nexus-scene").waitFor();
  return {touchSpatialNavigation:true,back:true,analyticsTouch:true,layoutWidth:true};
 });
 await mobile.close();
 const fallbackContext=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});await attach(fallbackContext);
 await fallbackContext.addInitScript(()=>{
  const native=HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext=function(type,...args){
   if(type==="webgl"||type==="webgl2"||type==="experimental-webgl")return null;
   return native.call(this,type,...args);
  };
 });
 const fallbackPage=await fallbackContext.newPage();await fallbackPage.goto(origin+"/dashboard",{waitUntil:"domcontentloaded"});
 await runCheck(fallbackPage,"nexus-owner-2d-fallback",async()=>{
  const nexus=fallbackPage.getByTestId("command-nexus"),map=nexus.locator(".nexus-2d-fallback");
  await map.waitFor({timeout:30000});
  await nexus.getByText("2D fallback active · all worlds remain navigable",{exact:true}).waitFor({timeout:30000});
  assert.equal(await nexus.locator(".nexus-scene").getAttribute("data-nexus-state"),"unavailable");
  const directory=map.locator(".nexus-2d-directory"),worlds=directory.getByRole("button");
  assert.equal(await worlds.count(),NEXUS_WORLDS.length,"2D fallback must expose every world");
  const rings=map.getByRole("group",{name:"Ring focus"});
  await rings.getByRole("button",{name:"Cognitive",exact:true}).click();
  assert.equal(await rings.getByRole("button",{name:"Cognitive",exact:true}).getAttribute("aria-pressed"),"true");
  await rings.getByRole("button",{name:"All",exact:true}).click();
  await map.getByRole("button",{name:"Zoom in"}).click();
  await map.getByRole("button",{name:"Fit",exact:true}).click();
  await snapTop(fallbackPage,"nexus-owner-2d-fallback");
  await directory.getByTestId("nexus-enter-agents").click();
  await nexus.getByRole("heading",{name:"Agents World",exact:true}).waitFor();
  return {webglUnavailableDetected:true,allWorldsAccessible:true,ringFilter:true,zoomAndFit:true,worldNavigation:true};
 });
 await fallbackContext.close();
}finally{await browser.close();writeFileSync(resolve(output,"nexus-owner-report.json"),JSON.stringify(report,null,2));if(report.failures.length)process.exitCode=1;}
