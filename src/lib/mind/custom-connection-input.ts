import { hasControlChar } from "./control-chars.ts";

/** Preserve the reviewed connection configuration; never silently discard credentials or required fields. */
export function reviewCustomConnectionInput(input: {kind:unknown;auth?:unknown;token?:unknown;fields?:unknown}):
  | {ok:true;auth:"none"|"bearer";token:string;fields:string[]}
  | {ok:false;error:string;code?:"missing_config"} {
  if(input.kind!=="http"&&input.kind!=="mcp")return {ok:false,error:"Choose a supported connection type. Nothing was saved."};
  if(input.auth!==undefined&&input.auth!=="none"&&input.auth!=="bearer")return {ok:false,error:"Choose a supported authentication method. Nothing was saved."};
  const auth=input.auth??"none";
  if(input.token!==undefined&&(typeof input.token!=="string"||input.token.length>500||hasControlChar(input.token)))return {ok:false,error:"The credential format is unsupported. Nothing was saved."};
  const token=input.token??"";
  if(auth==="none"&&token)return {ok:false,error:"No auth cannot include a credential. Review authentication and try again. Nothing was saved."};
  if(auth==="bearer"&&!token.trim())return {ok:false,code:"missing_config",error:"Bearer auth needs a token stored on the server. Nothing was saved."};
  if(input.kind==="mcp")return {ok:true,auth,token,fields:[]};
  const raw=input.fields??[];
  if(!Array.isArray(raw)||raw.length>12)return {ok:false,error:"Use at most 12 valid HTTP argument names. Nothing was saved."};
  const fields:string[]=[];
  for(const value of raw){
    if(typeof value!=="string"||!/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(value.trim())||["__proto__","constructor","prototype"].includes(value.trim())||fields.includes(value.trim()))return {ok:false,error:"HTTP argument names must be valid and unique. Nothing was saved."};
    fields.push(value.trim());
  }
  return {ok:true,auth,token,fields};
}
