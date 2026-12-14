import type { Sql } from "../../db.ts";
import { readDispatchPolicy,saveDispatchPolicy } from "../dispatch-controls.server.ts";
import { readHaltState } from "../halt.server.ts";
import type { NexusResourceCommand,NexusCommandResult } from "./nexus-actions.ts";
import { startsWork } from "./nexus-actions.ts";
type Dependencies={
 halt:(owner:string)=>Promise<"on"|"off"|"unknown">;
 readPolicy:typeof readDispatchPolicy;
 savePolicy:typeof saveDispatchPolicy;
 readJob:(id:string)=>Promise<{id:string;ownerId:string;kind:string;status:string;updatedAt:string}|null>;
 cancelJob:(owner:string,id:string)=>Promise<{id:string;status:string}|null>;
 browser:(sql:Sql,owner:string,body:Record<string,unknown>)=>Promise<{status:number;body:object}>;
};
const deny=(error:string):NexusCommandResult=>({ok:false,error});
/** Only the existing native owner/revision-checked resource commands are used.
 * These actions do not approve a tool call, place trades, start inference or expose a browser frame.
 */
export async function executeNexusResource(sql:Sql,owner:string,input:NexusResourceCommand,deps?:Partial<Dependencies>):Promise<NexusCommandResult>{
 if(owner!==input.ownerId||!owner)return deny("The signed-in account changed. No command was issued.");
 const halt=deps?.halt??readHaltState;
 if(startsWork(input.action)&&await halt(owner)!=="off")return deny("Emergency protection is engaged or unverified. Nothing was enabled.");
 if(input.action==="pause_provider_requests"||input.action==="resume_provider_requests"){
  const current=await (deps?.readPolicy??readDispatchPolicy)(owner,sql);
  if(String(current.revision)!==input.controlVersion||input.id!=="dispatch")return deny("Provider request policy changed. Refresh and review again.");
  const paused=input.action==="pause_provider_requests";
  if(current.paused===paused)return deny("Provider request policy is already in that state.");
  const result=await (deps?.savePolicy??saveDispatchPolicy)(owner,{paused,dailyLimit:current.dailyLimit,expectedRevision:current.revision},sql);
  return result.ok?{ok:true,message:paused?"New eligible provider dispatches are paused. Existing operations are not reversed.":"Provider request policy resumed; budgets and emergency protection still apply.",recordId:"finance:dispatch"}:deny(result.error);
 }
 if(input.action==="cancel_build_job"){
  const read=deps?.readJob??(await import("../pc-pairing/coordination.server.ts")).readJob;
  const cancel=deps?.cancelJob??(await import("../pc-pairing/coordination.server.ts")).requestJobCancel;
  const job=await read(input.id);
  if(!job||job.ownerId!==owner||job.kind!=="kimi-acp"||job.updatedAt!==input.controlVersion)return deny("Build job is not available at the reviewed version. Refresh before retrying.");
  if(job.status!=="queued"&&job.status!=="running")return deny("Build job no longer accepts cancellation.");
  const result=await cancel(owner,job.id);
  if(!result)return deny("No cancellation acknowledgment. Refresh the job before retrying.");
  return {ok:true,message:result.status==="cancelled"?"Queued Build job cancelled.":result.status==="cancel_requested"?"Build cancellation requested. Worker termination is not yet confirmed.":"Build cancellation state changed. Inspect the job receipt.",recordId:"pc-job:"+job.id};
 }
 const action=input.action==="stop_browser"?"stop":input.action==="takeover_browser"?"takeover":input.action==="handback_browser"?"handback":"recover";
 const browser=deps?.browser??(await import("../managed-browser.server.ts")).managedBrowserRequest;
 const result=await browser(sql,owner,{action,id:input.id,revision:Number(input.controlVersion)});
 const body=result.body as {session?:{id?:string;phase?:string};error?:string};
 if(result.status!==200||!body.session||body.session.id!==input.id)return deny(body.error??"Browser command outcome is not confirmed. Refresh the session.");
 if(body.session.phase==="uncertain")return deny("Browser worker outcome is uncertain. Inspect or recover the native session; do not assume the action succeeded.");
 const expected=action==="stop"?"closed":action==="takeover"?"manual":action==="handback"?"managed":null;
 if(expected&&body.session.phase!==expected)return deny("Browser phase did not reach the reviewed destination. Refresh before another action.");
 return {ok:true,message:"Browser worker acknowledged phase: "+body.session.phase+". Native controls remain available for direct interaction.",recordId:"managed-browser:"+input.id};
}
