import type { Workspace } from "../types.ts";
import { cancelRun, enqueueRun, pauseRun, resumeRun, setScheduleEnabled, revokeRunApproval, reviewMissedSchedule, hasUnresolvedRunOutcome, addSchedule } from "../fleet.ts";
import { changeChatMemory,setProjectArchived } from "../workspace.ts";
import { saveProjectTask } from "../project-workspace.ts";

export const NEXUS_WORKSPACE_ACTIONS = ["queue_agent","pause_run","resume_run","cancel_run","disable_schedule","enable_schedule","revoke_run_approval","review_schedule_skip","review_schedule_latest","task_start","task_complete","task_reopen","create_schedule_draft","archive_project","restore_project","disable_chat_memory","exclude_file_retrieval","archive_memory"] as const;
export const NEXUS_RESOURCE_ACTIONS = ["pause_provider_requests","resume_provider_requests","cancel_build_job","stop_browser","takeover_browser","handback_browser","recover_browser"] as const;
export const NEXUS_ACTIONS = [...NEXUS_WORKSPACE_ACTIONS,...NEXUS_RESOURCE_ACTIONS] as const;
export type NexusWorkspaceAction = typeof NEXUS_WORKSPACE_ACTIONS[number];
export type NexusResourceAction = typeof NEXUS_RESOURCE_ACTIONS[number];
export type NexusAction = typeof NEXUS_ACTIONS[number];
type BaseCommand = {ownerId:string;id:string;confirmation:"reviewed"};
export type NexusWorkspaceCommand = BaseCommand & {revision:string;action:NexusWorkspaceAction;goal?:string;scheduleName?:string;intervalMinutes?:number};
export type NexusResourceCommand = BaseCommand & {controlVersion:string;action:NexusResourceAction};
export type NexusCommand = NexusWorkspaceCommand | NexusResourceCommand;
export function isResourceAction(action:NexusAction):action is NexusResourceAction {return (NEXUS_RESOURCE_ACTIONS as readonly string[]).includes(action);}
export function isResourceCommand(input:NexusCommand):input is NexusResourceCommand {return isResourceAction(input.action);}
export type NexusCommandResult = {ok:true;message:string;recordId:string} | {ok:false;error:string};
export function parseNexusCommand(value:unknown):NexusCommand|null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const r=value as Record<string,unknown>;
  if(typeof r.ownerId!=="string"||!r.ownerId||r.ownerId.length>160||typeof r.id!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(r.id)||!NEXUS_ACTIONS.includes(r.action as NexusAction)||r.confirmation!=="reviewed")return null;
  const action=r.action as NexusAction;
  const base={ownerId:r.ownerId,id:r.id,confirmation:"reviewed" as const};
  if(isResourceAction(action)){
    if(typeof r.controlVersion!=="string"||r.controlVersion.length>80)return null;
    if(action==="cancel_build_job"){if(!Number.isFinite(Date.parse(r.controlVersion)))return null;}
    else if(!/^\d{1,10}$/.test(r.controlVersion))return null;
    if((action==="pause_provider_requests"||action==="resume_provider_requests")&&r.id!=="dispatch")return null;
    return {...base,action,controlVersion:r.controlVersion};
  }
  if(typeof r.revision!=="string"||!/^[a-f0-9]{64}$/.test(r.revision))return null;
  const needsGoal=action==="queue_agent"||action==="create_schedule_draft";
  if(needsGoal&&(typeof r.goal!=="string"||!r.goal.trim()||r.goal.trim().length>2000))return null;
  if(action==="create_schedule_draft"){
    if(typeof r.scheduleName!=="string"||!r.scheduleName.trim()||r.scheduleName.trim().length>80||typeof r.intervalMinutes!=="number"||!Number.isSafeInteger(r.intervalMinutes)||r.intervalMinutes<5||r.intervalMinutes>10080)return null;
    return {...base,revision:r.revision,action,goal:(r.goal as string).trim(),scheduleName:r.scheduleName.trim(),intervalMinutes:r.intervalMinutes};
  }
  return {...base,revision:r.revision,action,...(needsGoal?{goal:(r.goal as string).trim()}:{})};
}
export function startsWork(action:NexusAction){return action==="queue_agent"||action==="resume_run"||action==="enable_schedule"||action==="review_schedule_skip"||action==="review_schedule_latest"||action==="resume_provider_requests"||action==="takeover_browser"||action==="handback_browser";}
/** Reuses existing fleet transitions. No provider dispatch, tool approval or trade is executed here. */
export function applyNexusCommand(ws:Workspace,input:NexusCommand,stop:"on"|"off"|"unknown",now:string):{workspace?:Workspace;result:NexusCommandResult}{
  const deny=(error:string)=>({result:{ok:false as const,error}});
  if(isResourceCommand(input))return deny("This command requires the native resource handler.");
  if(startsWork(input.action)&&(stop!=="off"||ws.halted))return deny("Emergency protection is engaged or unverified. Nothing was queued or enabled.");
  if(input.action==="queue_agent"){
    const result=enqueueRun(ws,input.id,input.goal??"",now);
    if(!result.ok)return deny(result.error);
    return {workspace:result.ws,result:{ok:true,message:"Agent run saved in the queue. Execution and approvals are separate.",recordId:"run:"+result.run.id}};
  }
  if(input.action==="create_schedule_draft"){
    const interval=input.intervalMinutes;
    if(!input.goal||!input.scheduleName||typeof interval!=="number"||!Number.isSafeInteger(interval)||interval<5||interval>10080||!Number.isFinite(Date.parse(now)))return deny("Review a valid schedule draft.");
    const result=addSchedule(ws,input.scheduleName,input.id,interval,now,"UTC",null,0,input.goal);
    if(!result.ok)return deny(result.error);
    const job=result.ws.schedules[0];
    if(!job||ws.schedules.some(s=>s.id===job.id))return deny("A unique draft could not be saved.");
    // The native factory defaults to immediate enabled work. Save a disabled,
    // future-due draft atomically instead; enabling remains a separate review.
    const draft={...job,enabled:false,nextRunAt:new Date(Date.parse(now)+interval*60000).toISOString(),missedPolicy:"ask" as const};
    return {workspace:{...result.ws,schedules:[draft,...result.ws.schedules.slice(1)]},result:{ok:true,message:"Automation draft saved disabled. Review its timing and execution target before enabling; no run was dispatched.",recordId:"schedule:"+job.id}};
  }
  if(input.action==="archive_project"||input.action==="restore_project"){
    const project=ws.projects.find(p=>p.id===input.id),archive=input.action==="archive_project";
    if(!project)return deny("Project is no longer saved for this owner.");
    if(!archive&&project.lifecycle==="archived")return deny("Review the archived lifecycle in the native project workspace.");
    if(Boolean(project.archived)===archive)return deny("The project already has that saved archive state.");
    return {workspace:setProjectArchived(ws,project.id,archive),result:{ok:true,message:archive?"Project archived with its associations retained. Existing execution is not stopped by archiving.":"Project restored from its archive; no agent or schedule was started.",recordId:"project:"+project.id}};
  }
  if(input.action==="disable_chat_memory"){
    const chat=ws.chats.find(c=>c.id===input.id&&!c.temporary);
    if(!chat||ws.deletedChatIds?.includes(input.id))return deny("Saved conversation is unavailable.");
    if(chat.memory!=="on")return deny("Chat memory is already off.");
    return {workspace:changeChatMemory(ws,chat.id,"off"),result:{ok:true,message:"Chat memory turned off. Saved notes and other explicitly configured context permissions were not deleted or changed.",recordId:"chat:"+chat.id}};
  }
  if(input.action==="exclude_file_retrieval"){
    const file=ws.files.find(f=>f.id===input.id);
    if(!file||ws.deletedFileIds?.includes(input.id)||file.retrievalDisabled)return deny("The file is unavailable or already excluded.");
    return {workspace:{...ws,files:ws.files.map(f=>f.id===input.id?{...f,retrievalDisabled:true}:f)},result:{ok:true,message:"Future project retrieval disabled for this saved file. The original file was not deleted.",recordId:"file:"+file.id}};
  }
  if(input.action==="archive_memory"){
    const note=ws.memories.find(m=>m.id===input.id);
    if(!note||ws.deletedMemoryIds?.includes(input.id)||note.archived)return deny("The memory record is unavailable or already archived.");
    return {workspace:{...ws,memories:ws.memories.map(m=>m.id===input.id?{...m,archived:true,updatedAt:now}:m)},result:{ok:true,message:"Memory archived and excluded from future saved-note retrieval. Its original content and scope were retained.",recordId:"memory:"+note.id}};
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
  if(input.action==="review_schedule_skip"||input.action==="review_schedule_latest"){
    const job=ws.schedules.find(r=>r.id===input.id);
    if(!job?.recoveryPending)return deny("There is no unresolved missed occurrence for this schedule.");
    const latest=input.action==="review_schedule_latest",next=reviewMissedSchedule(ws,job.id,latest,now);
    const updated=next.schedules.find(r=>r.id===job.id);
    if(!updated||updated.recoveryPending||!updated.enabled)return deny("The missed occurrence could not be reviewed with the saved timing configuration.");
    return {workspace:next,result:{ok:true,message:latest?"Latest missed occurrence reviewed for the existing scheduler. The worker still has to dispatch it.":"Missed occurrences skipped; future schedule enabled.",recordId:"schedule:"+job.id}};
  }
  if(input.action==="task_start"||input.action==="task_complete"||input.action==="task_reopen"){
    // Composite IDs are matched exactly, never split on a delimiter that may occur in a real ID.
    const matches=ws.projects.flatMap(project=>(project.tasks??[]).filter(task=>project.id+":"+task.id===input.id).map(task=>({project,task})));
    if(matches.length!==1)return deny("Project task no longer has a unique saved identity.");
    const {project,task}=matches[0];
    if(project.archived||project.lifecycle==="archived")return deny("Restore the project in its native workspace before editing tasks.");
    const status=input.action==="task_start"?"doing":input.action==="task_complete"?"done":"todo";
    if(task.status===status)return deny("The task already has that saved status.");
    const next=saveProjectTask(ws,project.id,{...task,status,updatedAt:now});
    if(!next.ok)return deny(next.error);
    return {workspace:next.workspace,result:{ok:true,message:"Owner-reviewed project task status saved: "+status+". This is not proof that an agent executed or verified the task.",recordId:"task:"+input.id}};
  }
  const run=ws.runs.find(r=>r.id===input.id);if(!run)return deny("Run not found for this owner.");
  if(input.action==="revoke_run_approval"){
    if(!run.pendingApproval||!["requested","granted"].includes(run.pendingApproval.state)||["completed","failed","canceled"].includes(run.state))return deny("No revocable approval is available for this run.");
    const next=revokeRunApproval(ws,run.id,now);
    const updated=next.runs.find(r=>r.id===run.id);
    if(updated?.pendingApproval?.state!=="revoked")return deny("The authorization was not revoked.");
    return {workspace:next,result:{ok:true,message:"Run approval revoked and saved run paused. Previously dispatched actions are not reversed.",recordId:"run:"+run.id}};
  }
  if(input.action==="resume_run"&&hasUnresolvedRunOutcome(run))return deny("Resolve the previous dispatch outcome in native run controls before resuming.");
  const next=input.action==="pause_run"?pauseRun(ws,run.id):input.action==="resume_run"?resumeRun(ws,run.id):cancelRun(ws,run.id,now);
  const updated=next.runs.find(r=>r.id===run.id);
  if(!updated||updated.state===run.state)return deny("This run cannot make that transition. Check its current approval or unresolved outcome.");
  return {workspace:next,result:{ok:true,message:input.action==="resume_run"?"Run returned to the queue. No provider call was started by this command.":input.action==="cancel_run"?"Cancellation recorded. Already-dispatched outcomes may remain unknown.":"Run paused in saved workspace. A dispatched operation may still have an unknown outcome.",recordId:"run:"+run.id}};
}
