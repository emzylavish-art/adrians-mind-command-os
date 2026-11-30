import { createHash } from "node:crypto";
import { resolveDatabaseUrl } from "../../env.server.ts";
export function nexusChannel(owner:string){return "adrian_nexus_"+createHash("md5").update(owner,"utf8").digest("hex");}
/** Transaction poolers do not preserve LISTEN state. Never claim an active stream there. */
export function nexusWatchUrl(env:NodeJS.ProcessEnv=process.env):string|null {
  const raw=env.POSTGRES_URL_NON_POOLING?.trim()||resolveDatabaseUrl(env);
  if(!raw)return null;
  try{const url=new URL(raw);if(!/^postgres(?:ql)?:$/.test(url.protocol)||url.port==="6543"||url.searchParams.get("pgbouncer")==="true")return null;return raw;}catch{return null;}
}
