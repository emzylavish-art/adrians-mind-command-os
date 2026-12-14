import type { Sql } from "../../db.ts";
import type { PairedAgent, PcJob } from "../pc-pairing/store.ts";
import { accountProjectAvailable, validAccountProject } from "./account-workspace.ts";

export const MANAGED_BUILD_VERSION = "adrian-hosted-build-v1";
export const MANAGED_BUILD_MODEL = "grok-4.20-0309-non-reasoning";
export function managedBuildBinding(env: Record<string, string | undefined> = process.env) {
  const owner = env.ADRIAN_HOSTED_BUILD_OWNER_ID?.trim();
  const id = env.ADRIAN_HOSTED_BUILD_AGENT_ID?.trim();
  return owner && id && /^[a-f0-9]{24}$/.test(id) ? { owner, id } : null;
}
export function isManagedBuildAgent(owner: string, id: string, env: Record<string,string|undefined> = process.env): boolean {
  const binding = managedBuildBinding(env);
  return Boolean(binding && binding.owner === owner && binding.id === id);
}
export function managedBuildCwd(projectId: string) { return "project:" + projectId; }
export function managedBuildReady(agent: Pick<PairedAgent, "capabilities">): boolean {
  const caps = agent.capabilities;
  return Boolean(caps?.version === MANAGED_BUILD_VERSION && caps.codingRuntime && caps.cancellation && caps.fileProtocol === 2 && !caps.shell && !caps.localModel && !caps.busy);
}
export function managedPayloadProject(payload: Record<string, unknown> | undefined): string | null {
  return payload?.runtimeKind === "managed-hosted" && validAccountProject(payload.projectId) && payload.cwd === managedBuildCwd(payload.projectId) ? payload.projectId : null;
}
export function managedJobAllowed(job: Pick<PcJob, "ownerId" | "agentId" | "kind" | "payload" | "confirm">, env: Record<string,string|undefined> = process.env) {
  const binding = managedBuildBinding(env);
  const managed = job.payload?.runtimeKind === "managed-hosted";
  if (!binding || job.agentId !== binding.id) return !managed;
  if (!isManagedBuildAgent(job.ownerId, job.agentId, env) || !managedPayloadProject(job.payload) || job.confirm) return false;
  if (job.kind === "file-op") return ["list","read","write","search","rename","delete"].includes(String(job.payload?.operation));
  return job.kind === "kimi-acp" && ["plan","default","auto"].includes(String(job.payload?.mode));
}
export async function managedJobProjectAvailable(sql: Sql, job: Pick<PcJob, "ownerId" | "agentId" | "kind" | "payload" | "confirm">, lock = false) {
  if (!managedJobAllowed(job)) return false;
  if (job.payload?.runtimeKind !== "managed-hosted") return true;
  const project = managedPayloadProject(job.payload);
  return project !== null && await accountProjectAvailable(sql, job.ownerId, project, lock);
}
