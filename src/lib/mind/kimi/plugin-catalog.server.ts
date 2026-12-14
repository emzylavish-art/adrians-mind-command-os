import { getSql } from "../../db.ts";
import { decryptSecret } from "../connectors/crypto.ts";
import { parseKimiPluginCards, type KimiPluginCard } from "../plugin-catalog.ts";
export type { KimiPluginCard } from "../plugin-catalog.ts";
const MARKETPLACE = "https://code.kimi.ai/kimi-code/plugins/marketplace";

/** The complete returned page is available to the owner; no arbitrary forty-card limit.
 * The upstream protocol is not assumed to expose additional pages.
 */
export async function listKimiPlugins(ownerId: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: true; plugins: KimiPluginCard[] } | { ok: false; error: string }> {
 try {
  const sql = await getSql();
  const rows = await sql.query<{ access_token_enc: string }>("SELECT access_token_enc FROM mind_oauth_connections WHERE owner_id = $1 AND connector = $2",[ownerId, "kimi"]);
  const token = rows[0] ? decryptSecret(rows[0].access_token_enc) : "";
  if (!token) return {ok:false,error:"Connect Kimi Code first. Plugins are loaded from Kimi's own catalog."};
  const response = await fetchImpl(MARKETPLACE,{headers:{authorization:"Bearer "+token,accept:"application/json","user-agent":"kimi-code-cli/2.5.3"},redirect:"error",signal:AbortSignal.timeout(12000),cache:"no-store"});
  if(!response.ok||!response.body)return {ok:false,error:"Kimi's plugin catalog did not load. The login is saved, but the catalog was refused."};
  const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,body="";
  try{for(;;){const next=await reader.read();if(next.done)break;bytes+=next.value.byteLength;if(bytes>4_000_000){await reader.cancel();return {ok:false,error:"Kimi's returned catalogue exceeds the review size limit."}}body+=decoder.decode(next.value,{stream:true})}body+=decoder.decode()}finally{reader.releaseLock()}
  const payload=JSON.parse(body);
  const plugins=parseKimiPluginCards(payload);
  if(payload.nextCursor||payload.next_cursor||payload.next_page_token||payload.has_more===true)return {ok:false,error:"Kimi returned a paginated response with an unverified continuation contract. No complete catalogue is claimed."};
  return {ok:true,plugins};
 }catch{return {ok:false,error:"Kimi's catalogue could not be verified. Retry from the same authorized account."}}
}
