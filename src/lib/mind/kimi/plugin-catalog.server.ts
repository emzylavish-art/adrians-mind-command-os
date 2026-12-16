import { getSql } from "../../db.ts";
import { decryptSecret } from "../connectors/crypto.ts";
import { parseKimiPluginCards, type KimiPluginCard } from "../plugin-catalog.ts";
import { sharedIntegrationCircuits, type CircuitRegistry } from "../integration-resilience.ts";

/** Owner-scoped key: the marketplace call carries that owner’s Kimi token. */
export const kimiPluginCircuitKey = (ownerId: string) => "owner:" + ownerId + ":kimi:plugins";
export type { KimiPluginCard } from "../plugin-catalog.ts";
const MARKETPLACE = "https://code.kimi.ai/kimi-code/plugins/marketplace";

/** The complete returned page is available to the owner; no arbitrary forty-card limit.
 * The upstream protocol is not assumed to expose additional pages.
 */
export async function listKimiPlugins(ownerId: string, fetchImpl: typeof fetch = fetch, circuits?: CircuitRegistry | null): Promise<{ ok: true; plugins: KimiPluginCard[] } | { ok: false; error: string }> {
 // Injected fetch without a registry (tests) stays exempt; production uses the shared breaker.
 const registry = circuits === undefined ? (fetchImpl === fetch ? sharedIntegrationCircuits : null) : circuits;
 const circuitKey = kimiPluginCircuitKey(ownerId);
 const admitted = registry ? registry.admit(circuitKey) : null;
 if (admitted && !admitted.allowed) {
  return { ok: false, error: "Kimi’s plugin catalog is paused after repeated upstream failures. Nothing was requested. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + "." };
 }
 let fetching = false;
 let answeredStatus: number | null = null;
 try {
  const sql = await getSql();
  const rows = await sql.query<{ access_token_enc: string }>("SELECT access_token_enc FROM mind_oauth_connections WHERE owner_id = $1 AND connector = $2",[ownerId, "kimi"]);
  const token = rows[0] ? decryptSecret(rows[0].access_token_enc) : "";
  if (!token) {
   // No token means no request was made: resolve a trial lease rather than hold it.
   registry?.success(circuitKey);
   return {ok:false,error:"Connect Kimi Code first. Plugins are loaded from Kimi's own catalog."};
  }
  fetching = true;
  const response = await fetchImpl(MARKETPLACE,{headers:{authorization:"Bearer "+token,accept:"application/json","user-agent":"kimi-code-cli/2.5.3"},redirect:"error",signal:AbortSignal.timeout(12000),cache:"no-store"});
  answeredStatus = response.status;
  if(!response.ok||!response.body){
   if (registry) {
    if (response.status === 429 || response.status >= 500 || response.status === 408) registry.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? (response.headers?.get?.("retry-after") ?? null) : null });
    // A non-retryable refusal (401/403/404) or a 2xx with no body still means the
    // catalogue destination answered: resolve a trial lease.
    else registry.success(circuitKey);
   }
   return {ok:false,error:"Kimi's plugin catalog did not load. The login is saved, but the catalog was refused."};
  }
  const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,body="";
  try{for(;;){const next=await reader.read();if(next.done)break;bytes+=next.value.byteLength;if(bytes>4_000_000){await reader.cancel();registry?.success(circuitKey);return {ok:false,error:"Kimi's returned catalogue exceeds the review size limit."}}body+=decoder.decode(next.value,{stream:true})}body+=decoder.decode()}finally{reader.releaseLock()}
  let payload: { nextCursor?: unknown; next_cursor?: unknown; next_page_token?: unknown; has_more?: unknown };
  try { payload = JSON.parse(body) as typeof payload; } catch {
   // Kimi answered 2xx; an unreadable body is not a transport outage.
   registry?.success(circuitKey);
   return {ok:false,error:"Kimi's catalogue could not be verified. Retry from the same authorized account."};
  }
  const plugins=parseKimiPluginCards(payload);
  if(payload.nextCursor||payload.next_cursor||payload.next_page_token||payload.has_more===true){registry?.success(circuitKey);return {ok:false,error:"Kimi returned a paginated response with an unverified continuation contract. No complete catalogue is claimed."}}
  registry?.success(circuitKey);
  return {ok:true,plugins};
 }catch(caught){
  // A response-body deadline remains a transport outage after the status line;
  // other body-read breaks after 2xx remain answered shape defects.
  if (caught instanceof Error && caught.name === "TimeoutError") registry?.failure(circuitKey, { status: null });
  else if (answeredStatus !== null) {
   if (registry) {
    if (answeredStatus === 429 || answeredStatus >= 500 || answeredStatus === 408) registry.failure(circuitKey, { status: answeredStatus });
    else registry.success(circuitKey);
   }
  } else if (fetching) registry?.failure(circuitKey, { status: null });
  // A local pre-dispatch failure (store lookup or credential decrypt) never
  // reached Kimi: release any half-open trial lease instead of holding it.
  else registry?.success(circuitKey);
  return {ok:false,error:"Kimi's catalogue could not be verified. Retry from the same authorized account."}
 }
}
