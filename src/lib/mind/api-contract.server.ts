import {apiContractUrl,parseApiContract,type ApiContractReview} from "./api-contract.ts";
/** Fetch a public specification only from the fixed catalogue origin. No owner credential leaves this handler. */
export async function fetchApiContract(specification:unknown,request:typeof fetch=fetch):Promise<ApiContractReview>{
 const url=apiContractUrl(specification);
 if(!url)return {ok:false,error:"Choose a published API contract from the directory."};
 try{
  const response=await request(url,{method:"GET",headers:{accept:"application/json"},credentials:"omit",redirect:"error",signal:AbortSignal.timeout(12000)});
  if(!response.ok||!response.body)return {ok:false,error:"The published contract could not be retrieved."};
  const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,body="";
  try{while(true){const next=await reader.read();if(next.done)break;bytes+=next.value.byteLength;if(bytes>4_000_000){await reader.cancel();return {ok:false,error:"This contract exceeds the review size limit."}}body+=decoder.decode(next.value,{stream:true})}body+=decoder.decode()}finally{reader.releaseLock()}
  return parseApiContract(JSON.parse(body));
 }catch{return {ok:false,error:"The contract was unavailable or unreadable."}}
}
