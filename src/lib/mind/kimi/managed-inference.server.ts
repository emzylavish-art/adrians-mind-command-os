import { createHash } from "node:crypto";
import type { PairedAgent } from "../pc-pairing/store.ts";
import { admitManagedInference, managedInferenceStillAllowed } from "../pc-pairing/coordination.server.ts";
import { dispatchContext, reserveDispatchAttempt, settleDispatchResult } from "../dispatch-attempt.ts";
import { reserveResourceOperation, settleResourceOperation } from "../resource-governor.server.ts";
import { MANAGED_BUILD_MODEL, isManagedBuildAgent } from "./managed-build-authority.ts";

const MAX_REQUEST = 512 * 1024;
const MAX_RESPONSE = 4 * 1024 * 1024;
const MAX_OUTPUT = 8192;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const objectArray = (v: unknown, max: number) => Array.isArray(v) && v.length <= max && v.every(record);
const error = (message: string, status: number) => Response.json({ error: { message, type: "managed_build" } }, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });

/** Fixed model, text/function calls only, no server-side tools, no caller-supplied endpoint. */
export function readManagedInference(input: unknown): Record<string, unknown> | null {
  if (!record(input) || Buffer.byteLength(JSON.stringify(input)) > MAX_REQUEST || input.model !== MANAGED_BUILD_MODEL) return null;
  if (!objectArray(input.messages, 512) || !Array.isArray(input.messages) || !input.messages.length) return null;
  const messages: Record<string, unknown>[] = [];
  for (const msg of input.messages) {
    if (!record(msg) || !["system","developer","user","assistant","tool"].includes(String(msg.role))) return null;
    const content = msg.content;
    if (!(typeof content === "string" || (content === null && msg.role === "assistant") ||
      (Array.isArray(content) && content.every(part => record(part) && part.type === "text" && typeof part.text === "string")))) return null;
    const safe: Record<string, unknown> = { role: msg.role, content };
    if (typeof msg.name === "string") safe.name = msg.name;
    if (typeof msg.tool_call_id === "string") safe.tool_call_id = msg.tool_call_id;
    if (msg.tool_calls !== undefined) {
      if (!Array.isArray(msg.tool_calls) || msg.tool_calls.length > 64 || !msg.tool_calls.every(call => record(call) && call.type === "function" && typeof call.id === "string" && record(call.function) && typeof call.function.name === "string" && typeof call.function.arguments === "string")) return null;
      safe.tool_calls = msg.tool_calls.map(call => ({id: call.id,type:"function",function:{name:call.function.name,arguments:call.function.arguments}}));
    }
    messages.push(safe);
  }
  const result: Record<string, unknown> = { model: MANAGED_BUILD_MODEL, messages, stream: input.stream === true, n: 1 };
  if (input.n !== undefined && input.n !== 1) return null;
  const max = input.max_completion_tokens ?? input.max_tokens ?? MAX_OUTPUT;
  if (typeof max !== "number" || !Number.isSafeInteger(max) || max < 1) return null;
  result.max_tokens = Math.min(max, MAX_OUTPUT);
  if (input.tools !== undefined) {
    if (!Array.isArray(input.tools) || input.tools.length > 64 || !input.tools.every(tool => record(tool) && tool.type === "function" && record(tool.function) && typeof tool.function.name === "string")) return null;
    result.tools = input.tools.map(tool => ({ type: "function", function: { name: tool.function.name, description: typeof tool.function.description === "string" ? tool.function.description : undefined, parameters: record(tool.function.parameters) ? tool.function.parameters : {type:"object"} } }));
  }
  if (["auto","none","required"].includes(String(input.tool_choice))) result.tool_choice = input.tool_choice;
  else if (record(input.tool_choice) && input.tool_choice.type === "function" && record(input.tool_choice.function) && typeof input.tool_choice.function.name === "string") result.tool_choice = {type:"function",function:{name:input.tool_choice.function.name}};
  if (typeof input.parallel_tool_calls === "boolean") result.parallel_tool_calls = input.parallel_tool_calls;
  if (typeof input.temperature === "number" && Number.isFinite(input.temperature) && input.temperature >= 0 && input.temperature <= 2) result.temperature = input.temperature;
  if (input.stream === true) result.stream_options = { include_usage: true };
  return result;
}
export function managedProviderReceipt(text: string, stream: boolean) {
  let usage: {prompt_tokens?:number;completion_tokens?:number} | undefined;
  let id: string | undefined;
  let complete = false;
  let invalid = false;
  const entries = stream ? text.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()) : [text];
  for (const entry of entries) {
    if (entry === "[DONE]") { complete = true; continue; }
    try {
      const value = JSON.parse(entry);
      if (typeof value.id === "string") id = value.id;
      if (record(value.usage)) {
        const {prompt_tokens, completion_tokens} = value.usage;
        if (typeof prompt_tokens === "number" && Number.isSafeInteger(prompt_tokens) && prompt_tokens >= 0 && typeof completion_tokens === "number" && Number.isSafeInteger(completion_tokens) && completion_tokens >= 0) usage = {prompt_tokens, completion_tokens};
      }
      if (!record(value) || value.error) invalid = true;
      if (!stream && record(value) && Array.isArray(value.choices) && value.choices.length > 0) complete = true;
    } catch { invalid = true; }
  }
  return { usage, id, complete: complete && !invalid };
}

async function boundedResponse(upstream: Response) {
  if (!upstream.body) throw new Error("No provider response.");
  const reader = upstream.body.getReader();
  const parts: Uint8Array[] = [];
  let count = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      count += chunk.value.byteLength;
      if (count > MAX_RESPONSE) throw new Error("Provider response exceeded the worker limit.");
      parts.push(chunk.value);
    }
    return Buffer.concat(parts);
  } finally { await reader.cancel().catch(() => {}); }
}

export type ManagedInferenceDeps = {
  admit?: typeof admitManagedInference;
  stillAllowed?: typeof managedInferenceStillAllowed;
  reserveResource?: typeof reserveResourceOperation;
  settleResource?: typeof settleResourceOperation;
  reserveDispatch?: typeof reserveDispatchAttempt;
  settleDispatch?: typeof settleDispatchResult;
  fetcher?: typeof fetch;
  env?: Record<string,string|undefined>;
};

export async function handleManagedInference(agent: PairedAgent, input: Record<string,unknown>, signal: AbortSignal, deps: ManagedInferenceDeps = {}) {
  const env = deps.env ?? process.env;
  if (!isManagedBuildAgent(agent.ownerId, agent.id, env)) return error("This device is not an approved hosted worker.", 403);
  const jobId = input.jobId, receiptId = input.receiptId, callId = input.callId;
  if (![jobId,receiptId,callId].every(v => typeof v === "string" && /^[a-f0-9]{32}$/.test(v))) return error("A current job, receipt and unique call identity are required.", 400);
  const request = readManagedInference(input.request);
  if (!request) return error("Only bounded text and function calls for the configured Build model are supported.", 400);
  const key = env.ADRIAN_HOSTED_BUILD_XAI_KEY?.trim();
  if (!key) return error("The dedicated Build inference credential is not configured. No request was sent.", 503);
  const owner = agent.ownerId;
  const admission = { owner, agentId:agent.id, jobId:jobId as string, receiptId:receiptId as string, callId:callId as string };
  const digest = createHash("sha256").update(JSON.stringify(request)).digest("hex");
  let project: string | null;
  try { project = await (deps.admit ?? admitManagedInference)({...admission, digest}); }
  catch { return error("Durable Build authorization is unavailable. No request was sent.", 503); }
  if (!project) return error("Job, project, stop state, call allowance or call identity is unavailable. No request was sent.", 409);
  let resource: Awaited<ReturnType<typeof reserveResourceOperation>> | undefined;
  let reservationId: string | undefined;
  let dispatched = false;
  try {
    // UTF-8 bytes conservatively bound input tokens; actual reported usage settles it.
    resource = await (deps.reserveResource ?? reserveResourceOperation)({owner, taskId:admission.jobId,provider:"xai",model:MANAGED_BUILD_MODEL,free:false,inputTokens:Buffer.byteLength(JSON.stringify(request)),outputTokens:Number(request.max_tokens)});
    const monetary = await (deps.reserveDispatch ?? reserveDispatchAttempt)(owner,dispatchContext({operationId:admission.jobId+":"+admission.callId,taskId:admission.jobId,projectId:project,provider:"xai",model:MANAGED_BUILD_MODEL,stage:"managed-build",args:request,textOnly:false}));
    if (!monetary.ok) return error(monetary.error, monetary.status);
    reservationId = monetary.reservationId;
    if (signal.aborted || !await (deps.stillAllowed ?? managedInferenceStillAllowed)(admission)) return error("Build authorization changed before provider dispatch.", 409);
    dispatched = true;
    const upstream = await (deps.fetcher ?? fetch)("https://api.x.ai/v1/chat/completions", {method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+key},body:JSON.stringify(request),redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(50_000)])});
    const data = await boundedResponse(upstream);
    const receipt = managedProviderReceipt(data.toString("utf8"), request.stream === true);
    const ok = upstream.ok && receipt.complete;
    const requestId = upstream.headers.get("x-request-id") || receipt.id;
    await (deps.settleResource ?? settleResourceOperation)(resource,{outcome:ok?"succeeded":"unknown",usage:receipt.usage,requestId}).catch(()=>{});
    resource = undefined;
    await (deps.settleDispatch ?? settleDispatchResult)(owner,reservationId,{ok,dispatched:true,requestId}).catch(()=>{});
    reservationId = undefined;
    if (!upstream.ok) return error("The configured provider rejected the request. Review the exact usage record before starting another task.", upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502);
    if (!ok) return error("Provider completion could not be verified. No automatic retry was made.",502);
    return new Response(new Uint8Array(data),{status:200,headers:{"content-type":request.stream===true?"text/event-stream":"application/json","cache-control":"no-store"}});
  } catch {
    return error(dispatched?"Provider outcome is uncertain. No automatic replay was made.":"Resource authorization is unavailable or denied. No provider was called.", dispatched?502:409);
  } finally {
    if (resource) await (deps.settleResource ?? settleResourceOperation)(resource,{outcome:dispatched?"unknown":"not_dispatched"}).catch(()=>{});
    if (reservationId) await (deps.settleDispatch ?? settleDispatchResult)(owner,reservationId,{ok:false,dispatched}).catch(()=>{});
  }
}
