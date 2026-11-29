import assert from "node:assert/strict";
import { test } from "node:test";
import { managedBuildBinding, isManagedBuildAgent, managedBuildCwd, managedBuildReady, managedJobAllowed, managedPayloadProject } from "./managed-build-authority.ts";
const agentId = "ab".repeat(12);
const env = { ADRIAN_HOSTED_BUILD_OWNER_ID: "owner", ADRIAN_HOSTED_BUILD_AGENT_ID: agentId };
const payload = {runtimeKind:"managed-hosted",projectId:"project-1",cwd:managedBuildCwd("project-1"),mode:"auto"};
const job = {ownerId:"owner",agentId,kind:"kimi-acp" as const,confirm:false,payload};
test("managed execution is bound to one registered owner, explicit project and supported mode", () => {
  assert.deepEqual(managedBuildBinding(env),{owner:"owner",id:agentId});
  assert.equal(isManagedBuildAgent("other",agentId,env),false);
  assert.equal(managedJobAllowed(job,env),true);
  assert.equal(managedJobAllowed({...job,ownerId:"other"},env),false);
  assert.equal(managedJobAllowed({...job,kind:"shell"},env),false);
  assert.equal(managedJobAllowed({...job,agentId:"other"},env),false);
  assert.equal(managedJobAllowed({...job,payload:{...payload,mode:"yolo"}},env),false);
  assert.equal(managedJobAllowed({...job,payload:{...payload,cwd:"/etc"}},env),false);
  assert.equal(managedJobAllowed({...job,payload:{}},env),false);
  assert.equal(managedJobAllowed(job,{}),false);
  assert.equal(managedPayloadProject({...payload,projectId:"../other"}),null);
});
test("a label or old manifest does not attest an isolated worker", () => {
  const capabilities = {version:"adrian-hosted-build-v1",codingRuntime:true,cancellation:true,fileProtocol:2 as const,shell:false,localModel:false,busy:false,workspaceIds:[]};
  assert.equal(managedBuildReady({capabilities}),true);
  assert.equal(managedBuildReady({capabilities:{...capabilities,shell:true}}),false);
  assert.equal(managedBuildReady({capabilities:{...capabilities,busy:true}}),false);
  assert.equal(managedBuildReady({capabilities:{...capabilities,version:"old"}}),false);
  assert.equal(managedBuildReady({}),false);
});
