import { createHash } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { supabasePostgresPoolOptions } from "@/lib/auth/postgres-ssl.mjs";
import { resolveDatabaseUrl } from "@/lib/env.server";
import { getSql } from "@/lib/db";
export function nexusChannel(owner:string){return "adrian_nexus_"+createHash("md5").update(owner,"utf8").digest("hex");}
/** Transaction poolers do not preserve LISTEN state. Never claim an active stream there. */
export function nexusWatchUrl(env:NodeJS.ProcessEnv=process.env):string|null {
  const raw=env.POSTGRES_URL_NON_POOLING?.trim()||resolveDatabaseUrl(env);
  if(!raw)return null;
  try{const url=new URL(raw);if(!/^postgres(?:ql)?:$/.test(url.protocol)||url.port==="6543"||url.searchParams.get("pgbouncer")==="true")return null;return raw;}catch{return null;}
}
let active=0;
const headers={"cache-control":"private, no-store, no-transform","content-type":"text/event-stream; charset=utf-8","x-content-type-options":"nosniff","x-accel-buffering":"no"};
const unavailable=()=>Response.json({ok:false,error:"Live notification stream unavailable; use the 20-second refresh."},{status:503,headers:{"cache-control":"private, no-store"}});
/** Authenticated before entry. Bounded connection count and lifetime; no owner ID or data in the browser stream. */
export async function watchNexus(owner:string,signal:AbortSignal):Promise<Response>{
  const url=nexusWatchUrl();if(!url||active>=3||signal.aborted)return unavailable();
  active++;
  let pool:Pool|null=null,client:PoolClient|null=null,closed=false,timeout:ReturnType<typeof setTimeout>|null=null,debounce:ReturnType<typeof setTimeout>|null=null,heartbeat:ReturnType<typeof setInterval>|null=null;
  let finishStream:(()=>void)|null=null;
  const close=()=>{
    if(closed)return;closed=true;active=Math.max(0,active-1);
    if(timeout)clearTimeout(timeout);if(debounce)clearTimeout(debounce);if(heartbeat)clearInterval(heartbeat);
    signal.removeEventListener("abort",close);
    try{finishStream?.();}catch{/* stream already closed */}
    try{client?.release(true);}catch{/* already disconnected */}
    if(pool)void pool.end().catch(()=>{});
  };
  signal.addEventListener("abort",close,{once:true});
  try{
    const [migration]=await (await getSql()).query<{present:boolean}>("select to_regprocedure('public.adrian_nexus_notify()') is not null as present");
    if(!migration?.present||closed){close();return unavailable();}
    pool=new Pool({...supabasePostgresPoolOptions(url),max:1,connectionTimeoutMillis:3500,idleTimeoutMillis:1000,query_timeout:3500});
    pool.on("error",close);
    client=await pool.connect();
    if(closed){client.release(true);void pool.end().catch(()=>{});return unavailable();}
    const channel=nexusChannel(owner);
    client.on("error",close);
    await client.query("LISTEN "+channel); // channel is generated exclusively from a hex digest.
    if(closed)return unavailable();
    const connected=client;
    const stream=new ReadableStream<Uint8Array>({
      start(controller){
        const encoder=new TextEncoder();
        const send=(event:string)=>{if(closed)return;try{controller.enqueue(encoder.encode("event: "+event+"\ndata: 1\n\n"));}catch{close();}};
        const onNotification=(message:{channel:string;payload?:string})=>{
          if(message.channel!==channel||message.payload!=="changed"||closed||debounce)return;
          debounce=setTimeout(()=>{debounce=null;send("changed");},400);
        };
        finishStream=()=>{connected.removeListener("notification",onNotification);try{controller.close();}catch{/* canceled */}};
        connected.on("notification",onNotification);
        send("ready");
        heartbeat=setInterval(()=>send("heartbeat"),7000);
        timeout=setTimeout(()=>{send("end");close();},23000);
      },
      cancel(){close();}
    });
    return new Response(stream,{headers});
  }catch{close();return unavailable();}
}
