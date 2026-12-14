import {describeConnectedTools,selectSavedHttpRead,type SavedReadIntent,type ConnectedCandidate} from "./operator-tools.ts";
import type {PublicConnection} from "./custom-connection.ts";
export type SavedReadResult={ok:boolean;text:string;label:string};
type Deps={list:()=>Promise<PublicConnection[]>;run:(input:{id:string;operation:string;args:Record<string,unknown>;expectedRevision:string;signal?:AbortSignal;onDispatch?:()=>void})=>Promise<{ok:boolean;text:string}>;allowed:()=>Promise<boolean>};
const fail=(text:string,label="Connected tools"):SavedReadResult=>({ok:false,text,label});
export async function runSavedRead(action:SavedReadIntent,deps:Deps,signal?:AbortSignal,onDispatch?:()=>void):Promise<SavedReadResult>{
 if(signal?.aborted||!await deps.allowed())return fail("Execution is stopped or access could not be verified.");
 if(action.kind==="invalid")return fail(action.message);
 const rows=await deps.list();
 if(signal?.aborted||!await deps.allowed())return fail("The current access changed. No tool was called.");
 if(action.kind==="connections"){
   const found=describeConnectedTools(rows,action.query);
   return {ok:true,label:"Connected tools",text:[found.matched+" matching saved definitions of "+found.total+". Showing "+found.rows.length+".",
    ...found.rows.map(row=>row.connection+" · "+row.tool+" · "+(!row.ready?"not callable":row.review?"review required":"read setup available")),
    "This is discovery only. No external tool was called."].join("\n")};
 }
 const match=selectSavedHttpRead(action,rows);
 if(!match.ok)return fail(match.message);
 if(!match.row.revision||!await deps.allowed()||signal?.aborted)return fail("The saved definition or access changed. Nothing was called.");
 const result=await deps.run({id:match.row.id,operation:match.operation.name,args:match.args,expectedRevision:match.row.revision,signal,onDispatch});
 // A successful transport is not authorization to disclose a late result.
 // Preserve the distinction between an earlier request and a new dispatch.
 if(signal?.aborted||!await deps.allowed()||signal?.aborted)return fail("The connector request may have completed, but access or cancellation changed before its result could be returned. No automatic retry was made.");
 const latest=(await deps.list()).find(row=>row.id===match.row.id);
 if(signal?.aborted||!await deps.allowed()||signal?.aborted||!latest||latest.enabled===false||latest.revision!==match.row.revision)return fail("The saved connection changed before its result could be returned. No automatic retry was made.");
 return {ok:result.ok,label:match.row.label,text:result.text};
}
export async function runAuthorizedSavedRead(owner:string,action:SavedReadIntent,signal?:AbortSignal,onDispatch?:()=>void):Promise<SavedReadResult>{
 try{
  const {readHaltState}=await import("./halt.server.ts");
  const allowed=async()=>!signal?.aborted&&await readHaltState(owner)==="off";
  if(!owner||!await allowed())return fail("Execution is stopped or unavailable.");
  const {allowSharedMindRequest}=await import("./rate-limit.server.ts");
  if(!await allowSharedMindRequest("saved-connector-read",owner,8))return fail("Too many connector requests. Try again shortly.");
  const {databaseConfigured}=await import("./mcp/registry-store.ts");
  const {getSql}=await import("../db.ts");
  const db=databaseConfigured()?await getSql():null;
  const {listCustomConnections,callCustomConnection}=await import("./custom-connection.ts");
  return await runSavedRead(action,{allowed,list:()=>listCustomConnections(db,owner),run:input=>callCustomConnection({db,userId:owner,...input,confirmed:false,isHalted:async()=>!await allowed()})},signal,onDispatch);
 }catch{return fail("The saved connector operation could not be verified. No automatic retry or model substitution was started.");}
}
