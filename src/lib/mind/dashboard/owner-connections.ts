import { hasControlChar } from "../control-chars.ts";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";

export type DashboardConnection = { section: "tools" | "connected"; id: string; name: string; detail: string; status: string };

export const ownerConnections = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    if (context.userId === "dev-user") throw new Error("Sign in to see your connections.");
    const { CONNECTOR_IDS, CONNECTOR_DISPLAY_NAMES, readConnection } = await import("../connectors/store");
    const { hasDurableOAuthStore, readDurableConnection } = await import("../connectors/durable-oauth.server");
    const { listCustomConnections } = await import("../custom-connection");
    const { getSql } = await import("@/lib/db");
    const durable = hasDurableOAuthStore();
    const results = await Promise.allSettled(CONNECTOR_IDS.map(async (id): Promise<DashboardConnection | null> => {
      if (id === "notion" || id === "gmail") return null;
      const record = durable ? await readDurableConnection(context.userId, id) : readConnection(context.userId, id);
      if (!record) return null;
      return { section: "connected", id, name: CONNECTOR_DISPLAY_NAMES[id], detail: record.workspaceName || record.accountLabel || "", status: "Authorization saved" };
    }));
    const connections: DashboardConnection[] = [];
    const unavailable: string[] = [];
    results.forEach((result, i) => {
      if (result.status === "rejected") unavailable.push(CONNECTOR_DISPLAY_NAMES[CONNECTOR_IDS[i]]);
      else if (result.value) connections.push(result.value);
    });
    try {
      const gmailRecords = durable
        ? await (await import("../connectors/durable-oauth.server")).listDurableGmailConnections(context.userId)
        : [readConnection(context.userId, "gmail")].filter((record): record is NonNullable<typeof record> => Boolean(record));
      const activeGmail = durable
        ? await readDurableConnection(context.userId, "gmail")
        : readConnection(context.userId, "gmail");
      const { gmailConnectionCards } = await import("./owner-connections-core");
      connections.push(...gmailConnectionCards(gmailRecords, activeGmail?.externalAccountId));
    } catch { unavailable.push("Gmail accounts"); }
    try {
      const { savedNotionWorkspaces } = await import("../connectors/notion-oauth");
      for (const space of await savedNotionWorkspaces(context.userId)) {
        connections.push({ section: "connected", id: "notion/" + space.id, name: "Notion", detail: [space.name, space.attention].filter(Boolean).join(" · "), status: space.attention ? "Needs attention" : space.active ? "Selected workspace" : "Authorization saved" });
      }
    } catch { unavailable.push("Notion"); }
    try {
      if (!durable) throw new Error("Missing connection storage");
      const custom = await listCustomConnections(await getSql(), context.userId);
      for (const row of custom) connections.push({ section: row.kind === "http" ? "tools" : "connected", id: row.id, name: row.label, detail: row.host, status: row.enabled === false ? "Disabled" : row.error ? "Needs attention" : row.state === "ready" ? "Last check passed" : row.state });
    } catch {
      unavailable.push("Custom connections");
    }
    try {
      const { listAiProviders } = await import("../ai-provider-config.server");
      for (const provider of await listAiProviders(context.userId)) {
        const status = !provider.hasKey ? "Key missing" : provider.retryAt && Date.parse(provider.retryAt) > Date.now() ? "Needs attention" : provider.selectedModelAvailable === false ? "Selected model unavailable" : "Key saved";
        const detail = [provider.host, provider.defaultModel ? "Selected model: " + provider.defaultModel : "", provider.catalogCheckedAt ? "Catalogue checked: " + provider.catalogCheckedAt : "", provider.inferenceVerifiedAt ? "Recorded inference: " + provider.inferenceVerifiedAt + (provider.inferenceModel ? " (" + provider.inferenceModel + ")" : "") : ""].filter(Boolean).join(" · ");
        // Secret-free owner registry only. No new inference or catalogue discovery is initiated.
        connections.push({ section: "connected", id: "provider/" + provider.id, name: provider.label, detail, status });
      }
    } catch { unavailable.push("AI provider registry"); }
    try {
      if (!durable) throw new Error("Registry storage unavailable");
      const { listRegistryServers } = await import("../mcp/registry");
      for (const server of await listRegistryServers(context.userId, await getSql())) {
        connections.push({section:"tools",id:"mcp/"+server.id,name:server.label,detail:"Saved "+server.kind+" registry entry; no tool called",status:server.enabled?"Authorization/configuration saved":"Disabled"});
      }
    } catch { unavailable.push("MCP registry"); }
    return { ownerId: context.userId, connections, unavailable };
  });

/** Private overlay. The public fleet endpoint must never load an owner's grants. */
export const ownerNotionGraph = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    if (context.userId === "dev-user") throw new Error("Sign in to see your workspace graph.");
    const { readOwnerNotionGraph } = await import("./owner-notion-graph.server");
    return { ownerId: context.userId, ...await readOwnerNotionGraph(context.userId) };
  });

/** Same owner middleware and transaction contract as native fleet operations. */
export const nexusCommand = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => input)
  .handler(async ({ data, context }) => {
    const { parseNexusCommand, applyNexusCommand, startsWork, isResourceCommand } = await import("./nexus-actions");
    const input = parseNexusCommand(data);
    if (!input || input.ownerId !== context.userId || context.userId === "dev-user") return {ok:false as const,error:"Verify the current account, saved revision and exact reviewed action."};
    const { allowMindRequest } = await import("../limits");
    if (!allowMindRequest("nexus_command",context.userId,8)) return {ok:false as const,error:"Wait before issuing another command."};
    try {
      const { getSql } = await import("@/lib/db");
      const { snapshotRevision, updateOwnerWorkspace } = await import("../store");
      const { readHaltState } = await import("../halt.server");
      const { randomUUID } = await import("node:crypto");
      const sql=await getSql(), owner=context.userId;
      if(isResourceCommand(input)){const {executeNexusResource}=await import("./nexus-resource-actions.server");return await executeNexusResource(sql,owner,input);}
      const stop=startsWork(input.action)?await readHaltState(owner):"unknown";
      return await updateOwnerWorkspace<import("./nexus-actions").NexusCommandResult>(sql,owner,async(current,raw,tx)=>{
        if (!raw || snapshotRevision(raw)!==input.revision) return {result:{ok:false,error:"Saved workspace changed. Refresh and review the command again."}};
        let authoritative=stop;
        if(startsWork(input.action)){
          await tx.query("insert into mind_control(user_id,halted) values($1,false) on conflict do nothing",[owner]);
          const [row]=await tx.query<{halted:boolean}>("select halted from mind_control where user_id=$1 for update",[owner]);
          authoritative=stop==="off"&&row?.halted===false?"off":"unknown";
        }
        const at=new Date().toISOString();
        const next=applyNexusCommand(current,input,authoritative,at);
        if(!next.workspace||!next.result.ok)return {result:next.result};
        return {workspace:{...next.workspace,audit:[{id:randomUUID(),at,action:"nexus_"+input.action,target:input.id,result:next.result.message},...next.workspace.audit].slice(0,200)},result:next.result};
      });
    }catch{return {ok:false as const,error:"Command acknowledgment unavailable. Refresh the saved record before retrying."};}
  });

/** On-demand search of saved owner metadata beyond the bounded dashboard overview.
 * No model call, message body, memory body or provider secret is returned.
 */
export const searchNexusMetadata = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input:unknown)=>input)
  .handler(async ({data,context})=>{
    const fail=(error:string)=>({ok:false as const,ownerId:context.userId,error});
    const row=data&&typeof data==="object"&&!Array.isArray(data)?data as Record<string,unknown>:null;
    if(!row||row.ownerId!==context.userId||context.userId==="dev-user")return fail("Verify the current account before searching.");
    const query=typeof row.query==="string"?row.query.trim():"",exactId=typeof row.exactId==="string"?row.exactId:undefined;
    const offset=typeof row.offset==="number"&&Number.isSafeInteger(row.offset)?row.offset:0;
    if(query.length>120||(!exactId&&query.length<2)||exactId&&(exactId.length>200||hasControlChar(exactId))||offset<0||offset>10000)return fail("Search at least two characters of saved metadata.");
    const {allowMindRequest}=await import("../limits");if(!allowMindRequest("nexus_metadata_search",context.userId,20))return fail("Wait before searching again.");
    try{
      const {getSql}=await import("@/lib/db");const {readSnapshot,snapshotRevision}=await import("../store");const {projectNexusWorkspace}=await import("./nexus-data");
      const raw=await readSnapshot(await getSql(),context.userId);
      const result=projectNexusWorkspace(raw,true,{query,offset,exactId});
      return {ok:true as const,ownerId:context.userId,query,exactId:exactId??null,records:result.records,matches:result.matches??0,nextOffset:result.nextOffset??null,revision:snapshotRevision(raw)};
    }catch{return fail("Saved metadata could not be searched. The loaded dashboard remains available.");}
  });
