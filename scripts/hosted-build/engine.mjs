import { createServer, request as httpRequest } from "node:http";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdir } from "node:fs/promises";
import { once } from "node:events";
import { workspaceOperation, verifySource, prepareArtifact, collectArtifact, acpRead, acpWrite } from "./workspace.mjs";

export const MODEL="grok-4.20-0309-non-reasoning";
const MAX_OUTPUT=1000000;
const ROOT="/workspace";
const boundedInput=async stream=>{const parts=[];let bytes=0;for await(const part of stream){bytes+=part.length;if(bytes>4*1024*1024)throw Error("Job exceeds the container input limit.");parts.push(part);}return JSON.parse(Buffer.concat(parts).toString("utf8"));};
export function safeJob(job){
  const p=job?.payload;
  return job&&/^[a-f0-9]{16,64}$/.test(job.id)&&/^[a-f0-9]{24}$/.test(job.agentId)&&job.confirm===false&&p?.runtimeKind==="managed-hosted"&&typeof p.projectId==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(p.projectId)&&p.cwd==="project:"+p.projectId&&(
    job.kind==="file-op"&&["list","read","write","search","rename","delete"].includes(p.operation)||
    job.kind==="kimi-acp"&&["plan","default","auto"].includes(p.mode)&&typeof p.prompt==="string"&&p.prompt.trim()&&p.prompt.length<=100000
  );
}
async function modelBridge() {
  const server=createServer((incoming,outgoing)=>{
    if(incoming.method!=="POST"||incoming.url!=="/v1/chat/completions"){outgoing.writeHead(404);outgoing.end();return;}
    const upstream=httpRequest({socketPath:"/bridge/inference.sock",path:"/v1/chat/completions",method:"POST",headers:{"content-type":"application/json"}},response=>{
      outgoing.writeHead(response.statusCode||502,{"content-type":response.headers["content-type"]||"application/json"});
      response.pipe(outgoing);
    });
    upstream.on("error",()=>{if(!outgoing.headersSent)outgoing.writeHead(502,{"content-type":"application/json"});outgoing.end('{"error":{"message":"Managed inference is unavailable."}}');});
    incoming.pipe(upstream);
    outgoing.on("close",()=>upstream.destroy());
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  return {server,port:server.address().port};
}
export async function runCoding(job,{root=ROOT,spawnImpl=spawn,bridgeFactory=modelBridge,command="/opt/adrian/node_modules/@moonshot-ai/kimi-code/dist/main.mjs"}={}) {
  const p=job.payload;
  let sourceVerified,output="",outputComplete=true,dispatched=false,child,bridge,lines;
  const pending=new Map();let next=1,closed=false;
  const rejectAll=error=>{for(const item of pending.values()){clearTimeout(item.timer);item.reject(error);}pending.clear();};
  function send(message){if(closed||!child?.stdin?.writable)throw Error("Coding process stopped.");child.stdin.write(JSON.stringify(message)+"\n");}
  function call(method,params,timeout=30000){
    const id=next++;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(Error("ACP "+method+" timed out."));},timeout);
      pending.set(id,{resolve,reject,timer});
      try{send({jsonrpc:"2.0",id,method,params});}catch(e){clearTimeout(timer);pending.delete(id);reject(e);}
    });
  }
  const respond=(id,result)=>send({jsonrpc:"2.0",id,result});
  const deny=(id,message)=>send({jsonrpc:"2.0",id,error:{code:-32003,message}});
  async function handle(message){
    if(message.id!==undefined&&(message.result!==undefined||message.error!==undefined)){
      const item=pending.get(message.id);if(!item)return;
      pending.delete(message.id);clearTimeout(item.timer);
      if(message.error)item.reject(Error("Coding engine rejected the ACP request."));
      else item.resolve(message.result);return;
    }
    if(message.method==="session/update"){
      const update=message.params?.update||message.params||{};
      if(update.sessionUpdate==="agent_message_chunk"&&update.content?.type==="text"){
        const chunk=String(update.content.text||"");const remaining=MAX_OUTPUT-output.length;
        output+=chunk.slice(0,remaining);if(chunk.length>remaining)outputComplete=false;
      }return;
    }
    if(message.id===undefined)return;
    const params=message.params||{};
    try {
      if(message.method==="fs/read_text_file"){
        const text=await acpRead(root,params.path);
        const rows=text.split("\n");const start=Number.isSafeInteger(params.line)&&params.line>0?params.line-1:0;
        const limit=Number.isSafeInteger(params.limit)&&params.limit>0?params.limit:rows.length;
        return respond(message.id,{content:rows.slice(start,start+limit).join("\n")});
      }
      if(message.method==="fs/write_text_file"&&p.mode==="auto"){
        await acpWrite(root,params.path,params.content);return respond(message.id,{});
      }
      if(message.method==="session/request_permission"){
        const option=p.mode==="auto"&&Array.isArray(params.options)?params.options.find(option=>option.kind==="allow_once"&&typeof option.optionId==="string"):null;
        return respond(message.id,{outcome:option?{outcome:"selected",optionId:option.optionId}:{outcome:"cancelled"}});
      }
      return deny(message.id,"This callback is not allowed in the isolated coding worker.");
    } catch { if(!closed)deny(message.id,"Workspace operation was refused."); }
  }
  try {
    sourceVerified=await verifySource(root,job);
    if(p.artifactName){if(p.mode!=="auto")throw Error("An output artifact requires Run mode.");await prepareArtifact(root,p.artifactName);}
    bridge=await bridgeFactory();
    await mkdir("/tmp/adrian-kimi-home",{recursive:true,mode:0o700});
    child=spawnImpl(process.execPath,[command,"acp"],{cwd:root,stdio:["pipe","pipe","pipe"],env:{
      PATH:"/usr/local/bin:/usr/bin:/bin",HOME:"/tmp/adrian-kimi-home",KIMI_CODE_HOME:"/tmp/adrian-kimi-home",KIMI_DISABLE_TELEMETRY:"1",KIMI_CODE_NO_AUTO_UPDATE:"1",KIMI_CODE_TRUST_WORKSPACE:"1",
      KIMI_CODE_IDENTITY_NAME:"Adrian",KIMI_CODE_IDENTITY_SLUG:"adrian",KIMI_MODEL_NAME:MODEL,KIMI_MODEL_PROVIDER_TYPE:"openai",KIMI_MODEL_BASE_URL:"http://127.0.0.1:"+bridge.port+"/v1",KIMI_MODEL_API_KEY:"local-bridge-only",KIMI_MODEL_DISPLAY_NAME:"Adrian Grok",KIMI_MODEL_CAPABILITIES:"tool_use",KIMI_MODEL_MAX_CONTEXT_SIZE:"131072"
    }});
    child.stderr.resume();child.on("error",error=>{closed=true;rejectAll(error);});child.on("exit",()=>{closed=true;rejectAll(Error("Coding engine exited before completing."));});
    child.stdin.on("error",error=>rejectAll(error));
    lines=createInterface({input:child.stdout,crlfDelay:Infinity});
    let callbacks=Promise.resolve();
    lines.on("line",line=>{if(line.length>2*1024*1024){child.kill();return;}try{const message=JSON.parse(line);if(message.id!==undefined&&(message.result!==undefined||message.error!==undefined)||message.method==="session/update")void handle(message).catch(()=>child.kill());else callbacks=callbacks.then(()=>handle(message)).catch(()=>child.kill());}catch{child.kill();}});
    const initialized=await call("initialize",{protocolVersion:1,clientInfo:{name:"Adrian isolated hosted worker",version:"1.0.0"},clientCapabilities:{fs:{readTextFile:true,writeTextFile:p.mode==="auto"},terminal:false}});
    if(initialized?.protocolVersion!==1)throw Error("ACP version is not supported.");
    const session=await call("session/new",{cwd:root,mcpServers:[],additionalDirectories:[]});
    if(typeof session?.sessionId!=="string"||!session.sessionId)throw Error("No coding session was created.");
    await call("session/set_mode",{sessionId:session.sessionId,modeId:p.mode});
    sourceVerified=undefined;
    sourceVerified=await verifySource(root,job);
    if(p.artifactName)await prepareArtifact(root,p.artifactName);
    const prompt=p.prompt+(p.artifactName?"\n\nSave the approved output at artifacts/"+p.artifactName+" (maximum 1 MiB).":"");
    dispatched=true;
    const completion=await call("session/prompt",{sessionId:session.sessionId,prompt:[{type:"text",text:prompt}]},840000);
    await callbacks;
    if(!["end_turn","stop_sequence"].includes(completion?.stopReason))throw Error("Coding engine did not report a completed turn.");
    const artifact=p.artifactName?await collectArtifact(root,p.artifactName):undefined;
    return {ok:true,output:output||"Coding engine completed without assistant text. Review workspace changes.",outputComplete,sourceVerified,buildArtifact:artifact};
  }catch(error){return {ok:false,error:dispatched?"Coding outcome is incomplete or uncertain. Review recorded files before retrying.":(error?.message||"Coding preparation failed."),output,outputComplete:false,sourceVerified};}
  finally{closed=true;rejectAll(Error("Coding process closed."));lines?.close();child?.kill("SIGKILL");if(bridge?.server){bridge.server.closeAllConnections?.();bridge.server.close();}}
}
async function main(){
  if(process.getuid?.()===0)throw Error("The hosted engine refuses root execution.");
  const job=await boundedInput(process.stdin);
  if(!safeJob(job))throw Error("Job is not authorized for the isolated engine.");
  const result=job.kind==="file-op"?{ok:true,output:JSON.stringify(await workspaceOperation(ROOT,job.payload)),outputComplete:true}:await runCoding(job);
  process.stdout.write(JSON.stringify(result)+"\n");
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1])main().catch(error=>{process.stdout.write(JSON.stringify({ok:false,error:String(error?.message||"Worker failed").slice(0,1000),outputComplete:false})+"\n");process.exitCode=1;});
