import { createHash } from "node:crypto";
import { resolveDatabaseUrl } from "../../env.server.ts";
import { guardMindEnv, resolveMindProjectConfig } from "../isolation.ts";
export function nexusChannel(owner:string){return "adrian_nexus_"+createHash("md5").update(owner,"utf8").digest("hex");}
function projectRef(url:URL){
  const direct=/^db\.([a-z0-9]+)\.supabase\.(?:co|net)$/i.exec(url.hostname);
  if(direct)return direct[1].toLowerCase();
  if(!url.hostname.endsWith(".pooler.supabase.com"))return null;
  return /\.([a-z0-9]+)$/i.exec(decodeURIComponent(url.username))?.[1].toLowerCase()??null;
}
/** Transaction poolers cannot preserve LISTEN. A direct override must identify the existing runtime database. */
export function nexusWatchUrl(env:NodeJS.ProcessEnv=process.env):string|null {
  const runtime=resolveDatabaseUrl(env),raw=env.POSTGRES_URL_NON_POOLING?.trim()||runtime;
  const mindProjectConfig=resolveMindProjectConfig(env);
  if(!raw||!runtime)return null;
  try{
    const url=new URL(raw),current=new URL(runtime);
    const guard=(databaseUrl:string)=>guardMindEnv({databaseUrl,...mindProjectConfig}).ok;
    if(!guard(raw)||!guard(runtime)||!/^postgres(?:ql)?:$/.test(url.protocol)||!/^postgres(?:ql)?:$/.test(current.protocol)||url.port==="6543"||url.searchParams.get("pgbouncer")==="true")return null;
    const a=projectRef(url),b=projectRef(current),declared=mindProjectConfig.mindRef.toLowerCase();
    if(declared&&((a&&a!==declared)||(b&&b!==declared)))return null;
    if(url.pathname!==current.pathname)return null;
    if(a||b){if(!a||!b||a!==b)return null;}
    else if(url.hostname!==current.hostname||url.username!==current.username)return null;
    return raw;
  }catch{return null;}
}
