import { useEffect,useState } from "react";
import { getBearerToken } from "@/lib/auth/client";
import { NEXUS_INVALIDATE } from "@/lib/mind/dashboard/nexus-data";
export type NexusWatchMode="polling"|"connecting"|"connected"|"standby";
/** One visible-tab stream; authenticated fetch supports both session cookies and bearer previews. */
export function useNexusWatch(ownerId:string|null,live=true){
  const [mode,setMode]=useState<NexusWatchMode>(live?"polling":"standby");
  useEffect(()=>{
    if(!ownerId){setMode("polling");return;}
    if(!live){setMode("standby");return;}
    let disposed=false,controller:AbortController|null=null,retry:ReturnType<typeof setTimeout>|null=null;
    const schedule=(ms:number)=>{if(!disposed&&!document.hidden){if(retry)clearTimeout(retry);retry=setTimeout(()=>void connect(),ms);}};
    const connect=async()=>{
      if(disposed||document.hidden||controller)return;
      const ac=new AbortController();controller=ac;const bearer=getBearerToken();
      const deadline=setTimeout(()=>ac.abort(),30000);let ready=false;
      setMode("connecting");
      try{
        const response=await fetch("/api/mind/dashboard/health?watch=1",{credentials:"include",cache:"no-store",signal:ac.signal,headers:bearer?{authorization:"Bearer "+bearer}:{}});
        if(!response.ok||!response.body||!response.headers.get("content-type")?.includes("text/event-stream"))throw Error("No change stream");
        const reader=response.body.getReader(),decoder=new TextDecoder();let buffer="";
        const cancelRead=()=>{void reader.cancel().catch(()=>{});};
        ac.signal.addEventListener("abort",cancelRead,{once:true});
        if(ac.signal.aborted)cancelRead();
        try{
        while(!disposed&&!ac.signal.aborted){
          const {done,value}=await reader.read();if(done)break;
          if(ac.signal.aborted||disposed||bearer!==getBearerToken())break;
          buffer+=decoder.decode(value,{stream:true});if(buffer.length>4096)throw Error("Invalid change stream");
          let end:number;while((end=buffer.indexOf("\n\n"))>=0){
            const message=buffer.slice(0,end);buffer=buffer.slice(end+2);
            if(message.startsWith("event: ready\n")){ready=true;setMode("connected");window.dispatchEvent(new Event(NEXUS_INVALIDATE));}
            else if(message.startsWith("event: changed\n")&&ready)window.dispatchEvent(new Event(NEXUS_INVALIDATE));
          }
        }
        }finally{ac.signal.removeEventListener("abort",cancelRead);await reader.cancel().catch(()=>{});}
      }catch{/* visible polling remains active */}
      finally{clearTimeout(deadline);if(controller===ac)controller=null;if(!disposed){setMode("polling");schedule(ready?1200:60000);}}
    };
    const visibility=()=>{if(document.hidden){if(retry)clearTimeout(retry);controller?.abort();}else{if(retry)clearTimeout(retry);if(!controller)void connect();}};
    document.addEventListener("visibilitychange",visibility);void connect();
    return()=>{disposed=true;controller?.abort();if(retry)clearTimeout(retry);document.removeEventListener("visibilitychange",visibility);};
  },[ownerId,live]);
  return mode;
}
