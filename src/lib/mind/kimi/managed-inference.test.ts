import assert from "node:assert/strict";
import { test } from "node:test";
import { readManagedInference, managedProviderReceipt, handleManagedInference } from "./managed-inference.server.ts";
import { MANAGED_BUILD_MODEL } from "./managed-build-authority.ts";
import type { PairedAgent } from "../pc-pairing/store.ts";

const request = {model:MANAGED_BUILD_MODEL,messages:[{role:"user",content:"fixture"}],stream:true,max_tokens:99};
test("hosted inference accepts only the pinned model, text and local function tool declarations", () => {
  assert.equal(readManagedInference({...request,model:"another"}),null);
  assert.equal(readManagedInference({...request,messages:[{role:"user",content:[{type:"image_url",image_url:{url:"https://example.invalid"}}]}]}),null);
  assert.equal(readManagedInference({...request,tools:[{type:"web_search"}]}),null);
  const bounded = readManagedInference({...request,max_tokens:1000000,endpoint:"https://example.invalid",apiKey:"private"})!;
  assert.equal(bounded.max_tokens,8192);
  assert.equal(bounded.endpoint,undefined);
  assert.equal(bounded.apiKey,undefined);
  assert.deepEqual(bounded.stream_options,{include_usage:true});
  assert.deepEqual(managedProviderReceipt('data: {"id":"request","usage":{"prompt_tokens":10,"completion_tokens":5}}\n\ndata: [DONE]\n\n',true),{usage:{prompt_tokens:10,completion_tokens:5},id:"request",complete:true});
  assert.equal(managedProviderReceipt('data: {"id":"request"}',true).complete,false);
});
test("hosted inference cannot bypass owner binding or job admission", async () => {
  const agent = {id:"aa".repeat(12),ownerId:"owner"} as PairedAgent;
  const env = {ADRIAN_HOSTED_BUILD_OWNER_ID:"owner",ADRIAN_HOSTED_BUILD_AGENT_ID:agent.id,ADRIAN_HOSTED_BUILD_XAI_KEY:"fixture-only"};
  const input = {jobId:"bb".repeat(16),receiptId:"cc".repeat(16),callId:"dd".repeat(16),request};
  let admission = 0, fetches=0;
  const deps = {env,admit:async()=>{admission++;return null;},fetcher:async()=>{fetches++;throw Error("must not send");}};
  assert.equal((await handleManagedInference({...agent,ownerId:"other"},input,new AbortController().signal,deps)).status,403);
  assert.equal(admission,0);
  assert.equal((await handleManagedInference(agent,input,new AbortController().signal,deps)).status,409);
  assert.equal(admission,1);
  assert.equal(fetches,0);
});


test("a provider error or malformed frame is not turned into success by a later DONE marker", () => {
  assert.equal(managedProviderReceipt('data: {"error":{"message":"fixture"}}\n\ndata: [DONE]\n\n',true).complete,false);
  assert.equal(managedProviderReceipt('data: not-json\n\ndata: [DONE]\n\n',true).complete,false);
  assert.equal(managedProviderReceipt('{"id":"x"}',false).complete,false);
  assert.equal(managedProviderReceipt('{"id":"x","choices":[{"message":{"content":"fixture"}}]}',false).complete,true);
});
