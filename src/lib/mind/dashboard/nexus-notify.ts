import { NEXUS_INVALIDATE } from "./nexus-data";
/** An acknowledged write invalidates the display; no account or resource content is broadcast. */
export function notifyNexusChanged() {
  if(typeof window==="undefined")return;
  try{window.dispatchEvent(new Event(NEXUS_INVALIDATE));}catch{/* backup polling */}
  try{if(typeof BroadcastChannel==="function"){const channel=new BroadcastChannel(NEXUS_INVALIDATE);channel.postMessage("changed");channel.close();}}catch{/* backup polling */}
}
