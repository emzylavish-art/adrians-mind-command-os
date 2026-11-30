import type { Workspace } from "../types.ts";
import { cancelRun, enqueueRun, pauseRun, resumeRun, setScheduleEnabled } from "../fleet.ts";

export const NEXUS_ACTIONS = ["queue_agent","pause_run","resume_run","cancel_run","disable_schedule","enable_schedule"] as const;
export type NexusAction = typeof NEXUS_ACTIONS[number];
export type NexusCommand = { ownerId:string; revision:string; action:NexusAction; id:string; goal?:string; confirmation:"reviewed" };
export type NexusCommandResult = {ok:true;message:string;recordId:string} | {ok:false;error:string};
export function parseNexusCommand(value:unknown):NexusCommand|null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const r=value as Record<string,unknown>;
  if(typeof r.ownerId!=="string"||!r.ownerId||r.ownerId.length>160||typeof r.revision!=="string"||!/^[a-f0-9]{64}$/.test(r.revision)||typeof r.id!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(r.id)||!NEXUS_ACTIONS.includes(r.action as NexusAction)||r.confirmation!=="reviewed")return null;
  const action=r.action as NexusAction;
  if(action==="queue_agent"&&(typeof r.goal!=="string"||!r.goal.trim()||r.goal.trim().length>2000))return null;
  return {ownerId:r.ownerId,revision:r.revision,action,id:r.id,confirmation:"reviewed",...(action==="queue_agent"?{goal:(r.goal as string).trim()}:{})};
}
export function startsWork(action:NexusAction){return action==="queue_agent"||action==="resume_run"||action==="enable_schedule";}
/** Reuses existing fleet transitions. No provider dispatch, tool approval or trade is executed here. */
export function applyNexusCommand(ws:Workspace,input:NexusCommand,stop:"on"|"off"|"unknown",now:string):{workspace?:Workspace;result:NexusCommandResult}{
  const deny=(error:string)=>({result:{ok:false as const,error}});
  if(startsWork(input.action)&&(stop!=="off"||ws.halted))return deny("Emergency protection is engaged or unverified. Nothing was queued or enabled.");
  if(input.action==="queue_agent"){
    const result=enqueueRun(ws,input.id,input.goal??"",now);
    if(!result.ok)return deny(result.error);
    return {workspace:result.ws,result:{ok:true,message:"Agent run saved in the queue. Execution and approvals are separate.",recordId:"run:"+result.run.id}};
  }
  if(input.action==="enable_schedule"||input.action==="disable_schedule"){
    const job=ws.schedules.find(r=>r.id===input.id);if(!job)return deny("Schedule not found for this owner.");
    const enabled=input.action==="enable_schedule";
    if(job.enabled===enabled)return deny("The schedule is already in that state. Refresh before another command.");
    const next=setScheduleEnabled(ws,job.id,enabled,now,false);
    const changed=next.schedules.find(r=>r.id===job.id);
    if(!changed||changed.enabled!==enabled)return deny("The schedule cannot be changed with its current timing configuration.");
    return {workspace:next,result:{ok:true,message:enabled?"Schedule enabled. No missed execution was replayed by this command.":"Schedule disabled. Previously dispatched work is not reversed.",recordId:"schedule:"+job.id}};
  }
  const run=ws.runs.find(r=>r.id===input.id);if(!run)return deny("Run not found for this owner.");
  const next=input.action==="pause_run"?pauseRun(ws,run.id):input.action==="resume_run"?resumeRun(ws,run.id):cancelRun(ws,run.id,now);
  const updated=next.runs.find(r=>r.id===run.id);
  if(!updated||updated.state===run.state)return deny("This run cannot make that transition. Check its current approval or unresolved outcome.");
  return {workspace:next,result:{ok:true,message:input.action==="resume_run"?"Run returned to the queue. No provider call was started by this command.":input.action==="cancel_run"?"Cancellation recorded. Already-dispatched outcomes may remain unknown.":"Run paused in saved workspace. A dispatched operation may still have an unknown outcome.",recordId:"run:"+run.id}};
}
