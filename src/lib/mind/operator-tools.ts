import { githubAction } from "./github-turn.ts";
import { nativeReadRequest, type NativeRead } from "./native-connector-read.ts";

export type OperatorTool =
  | { kind: "github"; text: string }
  | { kind: "web"; query: string }
  | { kind: "native-read"; request: NativeRead }
  | { kind: "connections"; query?: string }
  | { kind: "invalid"; message: string }
  | { kind: "http"; name: string; args: Record<string, unknown> }
  | { kind: "connected"; name: string; connection?: string; args: Record<string, unknown>; confirmed: boolean };

export function operatorTool(text: string): OperatorTool | null {
  const request = text.trim();
  const github = githubAction(request);
  if (github) return { kind: "github", text: request };
  const native = nativeReadRequest(request);
  if (native) return { kind: "native-read", request: native };
  const web = /^(?:(?:can|could) you )?(?:please )?(?:(?:search|browse|check) (?:the )?(?:web|internet)(?: for)?|search online for|look up online|look online for) (.{1,300})$/i.exec(request);
  if (web) return { kind: "web", query: web[1] };
  // Route common public, time-sensitive questions from all four operator surfaces.
  // Keep private workspace questions and quoted instructions in their original context.
  if (request.length <= 300 && !/[\r\n]/.test(request) && !/\b(?:my|our|this chat|workspace|offline|without|do not|don't)\b/i.test(request)
    && /^(?:(?:what(?:'s| is) (?:the )?(?:current )?weather (?:like )?in)|(?:what (?:are|is) (?:the )?latest (?:news|headlines) (?:on|about|from))|(?:latest (?:news|headlines) (?:on|about|from))) .+/i.test(request)) {
    return { kind: "web", query: request };
  }
  if (/^(?:list|show)(?: my| available)? (?:connected tools|tools|api tools)[.!?]?$/i.test(request)) return { kind: "connections" };
  const toolSearch=/^(?:(?:can|could) you )?(?:find|search|list|show)(?: my| available)? connected tools (?:for|matching) (.{1,160})[.!?]?$/i.exec(request);
  if(toolSearch)return {kind:"connections",query:toolSearch[1].trim().replace(/[.!?]$/,"")};
  const connected = connectedToolRequest(/\bon server [0-9a-f-]{36}\b/i.test(request) ? request : request.replace(/^(confirm\s+)?(use|call|run) mcp tool\s+/i, (_, confirmation: string | undefined, verb: string) => `${confirmation || ""}${verb} tool `));
  if (connected) return connected;
  const api = /^(?:call|use|run) (?:api|http tool) (.{1,80}?)(?: (\{[\s\S]*\}))?$/i.exec(request);
  if (!api) return null;
  if (api[1].includes("{") || (api[2]?.length ?? 0) > 4000) return { kind: "invalid", message: "Provide a tool name and a JSON object of arguments up to 4,000 characters." };
  if (api[1].trim().toLowerCase() === "tool") return null;
  try {
    const args = api[2] ? JSON.parse(api[2]) : {};
    if (!args || Array.isArray(args) || typeof args !== "object") return { kind: "invalid", message: "Tool arguments must be a JSON object." };
    return { kind: "http", name: api[1].trim(), args };
  } catch { return { kind: "invalid", message: "The tool arguments are invalid JSON." }; }
}

/** Explicit tool commands only. Ordinary coding sentences must not match. */
export function connectedToolRequest(text: string): Extract<OperatorTool, { kind: "connected" | "invalid" }> | null {
  const request = text.trim().replace(/[.!?]$/, "");
  const confirmed = /^confirm\s+/i.test(request);
  const body = request.replace(/^confirm\s+/i, "").replace(/^\/tool\s+/i, "call tool ");
  const head = /^(?:use|call|run) (?:connected )?tool\s+/i.exec(body);
  if (!head) return null;
  let rest = body.slice(head[0].length);
  const jsonAt = rest.search(/\s\{/);
  const jsonText = jsonAt >= 0 ? rest.slice(jsonAt + 1) : "";
  if (jsonAt >= 0) rest = rest.slice(0, jsonAt);
  const on = /^(.*?)(?:\s+on\s+(.+))?$/.exec(rest.trim());
  const name = on?.[1]?.trim() ?? "";
  const connection = on?.[2]?.trim();
  if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(name)) return { kind: "invalid", message: "Use the advertised tool name. Nothing was called." };
  if (connection && (connection.length > 80 || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/.test(connection))) return { kind: "invalid", message: "Use the exact connection name. Nothing was called." };
  if (jsonText.length > 4000) return { kind: "invalid", message: "Provide a tool name and a JSON object of arguments up to 4,000 characters." };
  try {
    const args = jsonText ? JSON.parse(jsonText) : {};
    if (!args || Array.isArray(args) || typeof args !== "object") return { kind: "invalid", message: "Tool arguments must be a JSON object." };
    return { kind: "connected", name, ...(connection ? { connection } : {}), args, confirmed };
  } catch { return { kind: "invalid", message: "The tool arguments are invalid JSON." }; }
}

export type ConnectedCandidate = {
  id: string;
  label: string;
  kind: "mcp" | "http";
  method: "GET" | "POST" | "MCP";
  enabled?: boolean;
  revision?: string;
  operations: { name: string; compatible?: boolean; annotations?: { readOnlyHint?: boolean } }[];
};

export function selectConnectedTool(request: Extract<OperatorTool, { kind: "connected" }>, connections: ConnectedCandidate[]) {
  const enabled = connections.filter((row) => row.enabled !== false);
  const compatible = (row: ConnectedCandidate) => row.operations.filter((operation) => operation.compatible !== false);
  const named = enabled.flatMap((row) => compatible(row).filter((operation) => operation.name.toLowerCase() === request.name.toLowerCase()).map((operation) => ({ row, operation })));
  const namedPool = request.connection ? named.filter((item) => item.row.label.toLowerCase() === request.connection!.toLowerCase()) : named;
  const labelMatch = !request.connection && !namedPool.length
    ? enabled.filter((row) => row.label.toLowerCase() === request.name.toLowerCase() && compatible(row).length === 1).map((row) => ({ row, operation: compatible(row)[0] }))
    : [];
  const pool = namedPool.length ? namedPool : labelMatch;
  if (pool.length !== 1) {
    return {
      ok: false as const,
      message: pool.length
        ? "That tool name is on more than one connection. Say call tool NAME on CONNECTION. Nothing was called."
        : "That tool is not connected. Say list connected tools. Nothing was called.",
    };
  }
  const match = pool[0];
  return { ok: true as const, ...match, readOnly: match.row.kind === "http" && match.row.method === "GET" };
}

export const OPERATOR_RECIPES_KEY = "amcos.operator.recipes.v1";

export function readOperatorRecipes(raw: string | null): Record<string, string> {
  try {
    const data: unknown = JSON.parse(raw ?? "{}");
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    const valid = Object.entries(data).slice(0, 30).flatMap(([name, command]) =>
      /^[a-z0-9][a-z0-9 -]{0,59}$/.test(name) && typeof command === "string" && reusableCommand(command)
        ? [[name, command] as const] : []);
    return Object.fromEntries(valid);
  } catch { return {}; }
}

export function reusableCommand(text: string) {
  const action = operatorTool(text);
  if (!action || text.length > 600 || action.kind === "invalid" || action.kind === "http") return false;
  if (action.kind === "github") return githubAction(text)?.kind !== "update";
  if (action.kind === "connected") return !action.confirmed;
  return action.kind === "web" || action.kind === "connections";
}

/** Search saved capabilities without exposing secrets or creating execution authority. */
export function describeConnectedTools(connections: readonly ConnectedCandidate[], query="") {
 const terms=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
 const rows=connections.flatMap(row=>row.operations.map(operation=>({connection:row.label,tool:operation.name,ready:row.enabled!==false&&operation.compatible!==false,review:row.kind==="mcp"||row.method!=="GET"})));
 const matches=rows.filter(row=>terms.every(term=>(row.connection+" "+row.tool).toLowerCase().includes(term)));
 return {total:rows.length,matched:matches.length,rows:matches.slice(0,24)};
}

/** Direct backend turns may perform explicit saved HTTP reads or metadata discovery.
 * A model-generated instruction, POST or MCP write never becomes an approved action here.
 */
export type SavedReadIntent = Extract<OperatorTool,{kind:"connections"|"http"|"connected"|"invalid"}>;
export function savedReadIntent(raw:string):SavedReadIntent|null {
 const action=operatorTool(raw);
 return action&&(action.kind==="connections"||action.kind==="http"||action.kind==="connected"||action.kind==="invalid")?action:null;
}
export function selectSavedHttpRead(action:Extract<SavedReadIntent,{kind:"http"|"connected"}>,connections:ConnectedCandidate[]) {
 if(action.kind==="connected"){
   const match=selectConnectedTool(action,connections);
   if(!match.ok)return match;
   if(!match.readOnly)return {ok:false as const,message:"This operation requires the existing exact tool review and approval. Open Tools to review it. Nothing was called."};
   if(!match.row.revision)return {ok:false as const,message:"Refresh the saved connection before running it."};
   return {ok:true as const,row:match.row,operation:match.operation,args:action.args};
 }
 const enabled=connections.filter(row=>row.enabled!==false&&row.kind==="http");
 const byLabel=enabled.filter(row=>row.label.toLowerCase()===action.name.toLowerCase());
 const byTool=enabled.filter(row=>row.operations.some(op=>op.compatible!==false&&op.name.toLowerCase()===action.name.toLowerCase()));
 const rows=byLabel.length?byLabel:byTool;
 if(rows.length!==1)return {ok:false as const,message:"Choose one exact enabled HTTP connection. Nothing was called."};
 const row=rows[0];
 if(row.method!=="GET")return {ok:false as const,message:"This operation requires explicit write review in Tools. Nothing was called."};
 const exact=row.operations.filter(op=>op.compatible!==false&&op.name.toLowerCase()===action.name.toLowerCase());
 const candidates=exact.length?exact:byLabel.length?row.operations.filter(op=>op.compatible!==false):[];
 if(candidates.length!==1||!row.revision)return {ok:false as const,message:"Choose one compatible tool and refresh its saved definition. Nothing was called."};
 return {ok:true as const,row,operation:candidates[0],args:action.args};
}
