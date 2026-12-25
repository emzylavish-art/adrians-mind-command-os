import { createModuleCapabilityRegistry } from "./module-capabilities.ts";
import { resolveOAuthAccessToken } from "./connectors/token-refresh.ts";
import { haltIsOn } from "./halt.server.ts";

/** Read a repository using only the current owner's saved GitHub grant. */
export async function createAgentGithubReadTools(ownerId: string, deps: { token?: typeof resolveOAuthAccessToken; halt?: typeof haltIsOn; request?: typeof fetch } = {}) {
  if (!ownerId) return [];
  const halt = deps.halt ?? haltIsOn;
  const token = deps.token ?? resolveOAuthAccessToken;
  const request = deps.request ?? fetch;
  if (await halt(ownerId)) return [];
  const initial = await token({ ownerId, connector: "github" });
  if (!initial.ok) return [];
  const registry = createModuleCapabilityRegistry();
  registry.register({
    id: "github_get_repository", module: "integrations", operation: "get_repository", label: "GitHub",
    description: "Read current metadata for one GitHub repository accessible to the signed-in owner's connected GitHub account. Requires an owner and repository name.",
    inputSchema: { type: "object", properties: { owner: { type: "string" }, repo: { type: "string" } }, required: ["owner", "repo"], additionalProperties: false },
    outputSchema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" } }, required: ["ok", "text"], additionalProperties: false },
    permission: "read_only", readiness: "ready", sideEffects: [], connectionRevision: initial.grant.connectedAt, operationRevision: "github-get-repository-v1",
    execute: async (args, signal) => {
      const owner = args.owner, repo = args.repo;
      if (Object.keys(args).some(key => key !== "owner" && key !== "repo") || typeof owner !== "string" || typeof repo !== "string" || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) || !/^[A-Za-z0-9_.-]{1,100}$/.test(repo) || repo === "." || repo === "..") return { ok: false, text: "Provide a valid GitHub owner and repository name. Nothing was read." };
      try {
        if (signal.aborted || await halt(ownerId)) return { ok: false, text: "The GitHub read was stopped. Nothing was read." };
        const grant = await token({ ownerId, connector: "github", signal });
        if (!grant.ok || grant.grant.connectedAt !== initial.grant.connectedAt) return { ok: false, text: "GitHub authorization changed or is unavailable. Review the GitHub connection." };
        if (signal.aborted || await halt(ownerId)) return { ok: false, text: "The GitHub read was stopped. Nothing was read." };
        const response = await request(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, { headers: { Authorization: `Bearer ${grant.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, signal, redirect: "error" });
        if (!response.ok) return { ok: false, text: `GitHub could not read that repository (HTTP ${response.status}). Check access and the repository name.` };
        if (Number(response.headers.get("content-length") || 0) > 65536 || !response.body) return { ok: false, text: "GitHub returned an oversized or empty response." };
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.length;
            if (size > 65536) { await reader.cancel(); return { ok: false, text: "GitHub returned an oversized response." }; }
            chunks.push(part.value);
          }
        } finally { reader.releaseLock(); }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const data = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
        if (signal.aborted || await halt(ownerId)) return { ok: false, text: "The GitHub read was stopped before the result was returned." };
        return { ok: true, text: JSON.stringify({ full_name: data.full_name, description: data.description, html_url: data.html_url, private: data.private, default_branch: data.default_branch, updated_at: data.updated_at }).slice(0, 4000) };
      } catch { return { ok: false, text: "GitHub could not be reached or the read was interrupted. No result was returned." }; }
    },
  });
  return registry.agentTools();
}
