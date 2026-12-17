import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes, createHash } from "node:crypto";
import { mkdir, lstat, realpath, chmod, open, readFile, rename, rm } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { safeJob } from "./engine.mjs";

const exec=promisify(execFile), pause=ms=>new Promise(r=>setTimeout(r,ms));
const VERSION="adrian-hosted-build-v1", MAX_RESULT=12_500_000;
const terminal=new Set(["done","error","cancelled","timeout"]);
const digest=s=>createHash("sha256").update(s).digest("hex");
const failure=error=>({ok:false,error,outputComplete:false});
const nameFor=job=>"adrian-build-"+job.id;
const hex32=s=>typeof s==="string"&&/^[a-f0-9]{32}$/.test(s);
export function readConfig(env=process.env){
  const owner=env.ADRIAN_HOSTED_BUILD_OWNER_ID?.trim(),agentId=env.ADRIAN_HOSTED_BUILD_AGENT_ID?.trim(),token=env.ADRIAN_HOSTED_BUILD_AGENT_TOKEN?.trim(),image=env.ADRIAN_HOSTED_BUILD_IMAGE?.trim();
  const url=new URL(env.ADRIAN_HOSTED_BUILD_URL||"");
  const loopback=["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if(!owner||!/^[a-f0-9]{24}$/.test(agentId||"")||!token||!image||!/^[a-zA-Z0-9][a-zA-Z0-9./:_-]*@sha256:[a-f0-9]{64}$/.test(image)||url.username||url.password||url.search||url.hash||url.pathname!=="/"||!(url.protocol==="https:"||loopback&&url.protocol==="http:"))throw Error("Configure the owner, worker identity, token, digest-pinned image and exact website origin.");
  const configured=env.ADRIAN_HOSTED_BUILD_STATE_DIR;
  if(!configured||!configured.startsWith("/")||/[:,]/.test(configured)||[...configured].some(ch=>ch.charCodeAt(0)<=0x20))throw Error("A dedicated absolute state directory is required.");
  return {owner,agentId,token,image,origin:url.origin,state:resolve(configured)};
}
export function workspaceKey(owner,project){return digest(JSON.stringify([owner,project]));}
async function privateDir(path){
  await mkdir(path,{recursive:true,mode:0o700});
  const s=await lstat(path);
  if(!s.isDirectory()||s.isSymbolicLink()||await realpath(path)!==resolve(path)||s.uid!==process.getuid())throw Error("The state directory must be owned by this dedicated worker.");
  await chmod(path,0o700);return path;
}
export function podmanArgs(config,job,workspace,bridge,uid=process.getuid(),gid=process.getgid()){
  if(!safeJob(job)||job.agentId!==config.agentId||!uid||!Number.isInteger(gid))throw Error("Invalid sandbox identity.");
  const writable=job.kind==="kimi-acp"?job.payload.mode==="auto":["write","rename","delete"].includes(job.payload.operation);
  return ["run","--name",nameFor(job),"--pull=never","--network=none","--cap-drop=ALL","--security-opt=no-new-privileges","--read-only","--userns=keep-id","--user",uid+":"+gid,"--pids-limit=128","--memory=2g","--cpus=2","--http-proxy=false","--tmpfs","/tmp:rw,nosuid,nodev,size=268435456","--workdir","/workspace","--volume",workspace+":/workspace:"+(writable?"rw,Z":"ro,Z"),"--volume",bridge+":/bridge:ro,Z","--interactive",config.image];
}
async function atomicJson(path,value){
  const tmp=path+"."+randomBytes(12).toString("hex")+".tmp";
  const fd=await open(tmp,"wx",0o600);
  try{await fd.writeFile(JSON.stringify(value));await fd.sync();}finally{await fd.close();}
  try{await rename(tmp,path);const dir=await open(dirname(path),"r");try{await dir.sync();}finally{await dir.close();}}finally{await rm(tmp,{force:true});}
}
export function journalAt(state){
  const path=join(state,"active.json");
  return {async read(){try{const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>16_000_000)throw Error("Unsafe worker journal.");return JSON.parse(await readFile(path,"utf8"));}catch(e){if(e.code==="ENOENT")return null;throw e;}},write:value=>atomicJson(path,value),async clear(){await rm(path,{force:true});const dir=await open(state,"r");try{await dir.sync();}finally{await dir.close();}}};
}
export function apiFor(config,fetcher=fetch){
  async function call(path,body,signal,timeout=10000,raw=false){
    const res=await fetcher(config.origin+path,{method:body===undefined?"GET":"POST",headers:{authorization:"Bearer "+config.token,"content-type":"application/json","x-adrian-build-review":"1","x-adrian-build-artifact":"1"},body:body===undefined?undefined:JSON.stringify(body),redirect:"error",signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout)});
    if(raw)return res;
    if(!res.ok)throw Error("Worker API request failed ("+res.status+").");
    const value=await res.json();
    if(value?.ok!==true)throw Error("Worker API did not confirm the operation.");
    return value;
  }
  const jobs="/api/mind/pc/jobs";
  return {heartbeat:busy=>call(jobs,{action:"heartbeat",capabilities:{version:VERSION,shell:false,fileProtocol:2,cancellation:true,codingRuntime:true,localModel:false,busy,workspaceIds:[]}}),offer:async()=>(await call(jobs+"?delivery=offer")).job,accept:(jobId,receiptId)=>call(jobs,{jobId,receiptId}),status:async id=>(await call(jobs+"?jobId="+encodeURIComponent(id))).job?.status,result:(jobId,receiptId,result)=>call("/api/mind/pc/result",{jobId,receiptId,...result}),event:(jobId,type,payload)=>call("/api/mind/pc/events",{jobId,type,payload}),inference:(jobId,receiptId,request,signal)=>call(jobs,{action:"managed-inference",jobId,receiptId,callId:randomBytes(16).toString("hex"),request},signal,65000,true)};
}
async function cleanContainer(job){
  await exec("podman",["rm","--force","--ignore",nameFor(job)],{timeout:30000});
}
async function readLimitedBytes(res,maxBytes){
  const declared=Number(res.headers.get("content-length"));
  if(Number.isFinite(declared)&&declared>maxBytes){await res.body?.cancel().catch(()=>{});throw Error("Inference response exceeds the limit.");}
  if(!res.body){const buf=Buffer.from(await res.arrayBuffer());if(buf.length>maxBytes)throw Error("Inference response exceeds the limit.");return buf;}
  const reader=res.body.getReader(),chunks=[];let total=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>maxBytes){await reader.cancel().catch(()=>{});throw Error("Inference response exceeds the limit.");}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
  return Buffer.concat(chunks,total);
}
async function startBridge(api,entry,folder,signal){
  const socket=join(folder,"inference.sock");
  await rm(socket,{force:true});
  const server=createServer(async(req,res)=>{
    if(req.method!=="POST"||req.url!=="/v1/chat/completions"){res.writeHead(404);res.end();return;}
    const abort=new AbortController();
    res.on("close",()=>abort.abort());
    try{
      const chunks=[];let n=0;
      for await(const chunk of req){n+=chunk.length;if(n>512*1024)throw Error("Inference request exceeds the limit.");chunks.push(chunk);}
      const request=JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if(signal.aborted||abort.signal.aborted)throw Error("Job stopped.");
      const response=await api.inference(entry.job.id,entry.receiptId,request,AbortSignal.any([signal,abort.signal]));
      const data=await readLimitedBytes(response,4*1024*1024);
      if(!res.destroyed){res.writeHead(response.status,{"content-type":response.headers.get("content-type")||"application/json","cache-control":"no-store"});res.end(data);}
    }catch{if(!res.destroyed){res.writeHead(502,{"content-type":"application/json"});res.end(JSON.stringify({error:{message:"Managed inference could not be confirmed. No automatic retry was made."}}));}}
  });
  server.requestTimeout=70000;server.listen(socket);
  await once(server,"listening");await chmod(socket,0o600);
  return server;
}
export async function executeContainer(config,api,entry,{cleanup=cleanContainer,spawnImpl=spawn,shutdownSignal}={}){
  const {job}=entry,controller=new AbortController();
  const workspace=await privateDir(join(config.state,"projects",workspaceKey(config.owner,job.payload.projectId)));
  const bridge=await privateDir(join(config.state,"bridges",job.id));
  let server,child,timer,watch,stopReason="",running=true;
  const stop=reason=>{if(!stopReason){stopReason=reason;controller.abort();child?.kill("SIGTERM");}};
  const shutdown=()=>stop("Worker shutdown interrupted execution.");
  shutdownSignal?.addEventListener("abort",shutdown,{once:true});
  try{
    if(shutdownSignal?.aborted||await api.status(job.id)!=="running")return {ok:false,error:"The job is no longer running.",outputComplete:false};
    server=await startBridge(api,entry,bridge,controller.signal);
    if(controller.signal.aborted)return failure("Worker stopped before container execution.");
    child=spawnImpl("podman",podmanArgs(config,job,workspace,bridge),{stdio:["pipe","pipe","ignore"],shell:false});
    const chunks=[];let bytes=0;
    const exit=new Promise((res,rej)=>{child.once("error",rej);child.once("close",(code,signal)=>res({code,signal}));});
    child.stdout.on("data",chunk=>{bytes+=chunk.length;if(bytes>MAX_RESULT)stop("Worker output limit exceeded.");else chunks.push(chunk);});
    child.stdin.on("error",()=>{stop("Container input delivery failed.");});
    child.stdin.end(JSON.stringify(job));
    timer=setTimeout(()=>stop("Worker execution time limit reached."),15*60*1000);
    watch=(async()=>{while(running&&!controller.signal.aborted){await pause(2000);if(!running||controller.signal.aborted)break;try{const status=await api.status(job.id);if(status!=="running")stop(status==="cancel_requested"?"cancelled":"Job authorization is no longer active.");}catch{stop("Job authorization became unavailable.");}}})();
    const aborted=new Promise(res=>{if(controller.signal.aborted)res(null);else controller.signal.addEventListener("abort",()=>res(null),{once:true});});
    const ended=await Promise.race([exit,aborted]);
    if(!ended||stopReason)return {...failure(stopReason==="cancelled"?"Execution stopped. Review any completed file effects.":stopReason||"Execution interrupted."),cancelled:stopReason==="cancelled"};
    if(![0,1].includes(ended.code)||ended.signal)return failure("Container exited without a confirmed result. Review workspace before retrying.");
    const value=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if(typeof value?.ok!=="boolean"||typeof value.output!=="string"&&value.output!==undefined)throw Error("Invalid engine result.");
    const result={ok:value.ok,output:typeof value.output==="string"?value.output:"",error:typeof value.error==="string"?value.error.slice(0,2000):"",outputComplete:value.outputComplete===true};
    if(job.payload.artifactName&&value.buildArtifact?.name===job.payload.artifactName)result.buildArtifact=value.buildArtifact;
    if(value.sourceVerified&&/^[a-f0-9]{64}$/.test(value.sourceVerified.sourceDigest||"")&&Number.isSafeInteger(value.sourceVerified.fileCount)&&value.sourceVerified.fileCount>0&&value.sourceVerified.fileCount<=100){
      await api.event(job.id,"source_verified",value.sourceVerified);
    }
    return result;
  }catch{return failure("Worker execution could not be confirmed. Review the workspace before retrying.");}
  finally{
    running=false;controller.abort();clearTimeout(timer);shutdownSignal?.removeEventListener("abort",shutdown);
    server?.closeAllConnections?.();server?.close();
    // Never report completion or cancellation until the named container has been removed.
    await cleanup(job);
    await rm(bridge,{recursive:true,force:true});
    await watch?.catch(()=>{});
  }
}
export async function processOne(config,api,journal,execute,cleanup=cleanContainer){
  let entry=await journal.read();
  if(!entry){
    const job=await api.offer();if(!job)return false;
    if(!safeJob(job)||job.agentId!==config.agentId||!hex32(job.id))throw Error("The offered job is not authorized for this worker.");
    entry={job,receiptId:randomBytes(16).toString("hex"),phase:"offered"};await journal.write(entry);
  }
  if(!safeJob(entry.job)||entry.job.agentId!==config.agentId||!hex32(entry.job.id)||!hex32(entry.receiptId)||!["offered","started","result"].includes(entry.phase))throw Error("Worker journal cannot be safely recovered.");
  if(entry.phase==="started"){
    // A previous process may have performed effects. Clean up and do not replay it.
    await cleanup(entry.job);
    entry={...entry,phase:"result",result:failure("Worker restarted before recording the outcome. Review the workspace; execution was not replayed.")};await journal.write(entry);
  }
  if(entry.phase==="offered"){
    const status=await api.status(entry.job.id);
    if(terminal.has(status)){await journal.clear();return true;}
    if(status==="cancel_requested"){entry={...entry,phase:"result",result:{...failure("Cancelled before container execution."),cancelled:true}};await journal.write(entry);}
    else{
      // Retry only the exact receipt, never create a second delivery identity.
      const accepted=await api.accept(entry.job.id,entry.receiptId);
      if(accepted.accepted!==true||accepted.status!=="running")throw Error("Delivery receipt was not confirmed; no execution started.");
      entry={...entry,phase:"started"};await journal.write(entry);
      const result=await execute(config,api,entry);
      entry={...entry,phase:"result",result};await journal.write(entry);
    }
  }
  if(entry.phase==="result"){
    if(typeof entry.result?.ok!=="boolean")throw Error("Invalid saved worker result.");
    const reply=await api.result(entry.job.id,entry.receiptId,entry.result);
    if(!terminal.has(reply.status))throw Error("Result not acknowledged as terminal.");
    await journal.clear();
  }
  return true;
}
async function validateRuntime(config){
  const {stdout}=await exec("podman",["info","--format","json"],{timeout:30000});
  if(JSON.parse(stdout)?.host?.security?.rootless!==true)throw Error("A rootless Podman runtime is required.");
  await exec("podman",["image","exists",config.image],{timeout:30000});
  // Probe the exact image and isolation flags before announcing availability.
  const job={id:"0".repeat(32),agentId:config.agentId,kind:"file-op",confirm:false,payload:{runtimeKind:"managed-hosted",projectId:"probe",cwd:"project:probe",operation:"list"}};
  const probe=await privateDir(join(config.state,"probe")),bridge=await privateDir(join(config.state,"probe-bridge"));
  const args=podmanArgs(config,job,probe,bridge);
  // Override only the immutable image entrypoint for a bounded no-network smoke test.
  args.splice(1,0,"--entrypoint","node");
  args.push("-e","if(process.getuid()===0||!require('fs').existsSync('/opt/adrian/engine/engine.mjs'))process.exit(1)");
  await cleanContainer(job);
  try{await exec("podman",args,{timeout:45000});}finally{await cleanContainer(job);}
}
async function main(){
  if(process.platform!=="linux"||process.getuid()===0||process.env.ADRIAN_HOSTED_BUILD_LOCKED!=="1")throw Error("Use run.sh as a dedicated non-root Linux service user.");
  const config=readConfig();
  await privateDir(config.state);await validateRuntime(config);
  const api=apiFor(config),journal=journalAt(config.state);
  let busy=false,stopping=false;
  const shutdown=new AbortController();
  const stop=()=>{stopping=true;shutdown.abort();};
  process.on("SIGTERM",stop);
  process.on("SIGINT",stop);
  const beat=async()=>{try{await api.heartbeat(busy||Boolean(await journal.read()));}catch{/* No stale ready declaration on failure. */}};
  await beat();const interval=setInterval(()=>void beat(),15000);
  try{while(!stopping){try{busy=Boolean(await journal.read());await beat();busy=true;const worked=await processOne(config,api,journal,(c,p,e)=>executeContainer(c,p,e,{shutdownSignal:shutdown.signal}));busy=false;await beat();if(!worked)await pause(2500);}catch{busy=true;await beat();console.error("Hosted worker paused: an operation or receipt was not confirmed.");await pause(5000);}}}
  finally{clearInterval(interval);await api.heartbeat(true).catch(()=>{});}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)main().catch(e=>{console.error(String(e?.message||"Worker failed."));process.exitCode=1;});
