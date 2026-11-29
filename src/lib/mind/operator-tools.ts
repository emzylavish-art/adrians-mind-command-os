import { githubAction } from "./github-turn.ts";

export type OperatorTool =
  | { kind: "github"; text: string }
  | { kind: "web"; query: string }
  | { kind: "connections" }
  | { kind: "invalid"; message: string }
  | { kind: "http"; name: string; args: Record<string, unknown> };

export function operatorTool(text: string): OperatorTool | null {
  const request = text.trim();
  const github = githubAction(request);
  if (github && github.kind !== "update") return { kind: "github", text: request };
  const web = /^(?:(?:can|could) you )?(?:please )?(?:(?:search|browse|check) (?:the )?(?:web|internet)(?: for)?|search online for|look up online|look online for) (.{1,300})$/i.exec(request);
  if (web) return { kind: "web", query: web[1] };
  // Route common public, time-sensitive questions from all four operator surfaces.
  // Keep private workspace questions and quoted instructions in their original context.
  if (request.length <= 300 && !/[\r\n]/.test(request) && !/\b(?:my|our|this chat|workspace|offline|without|do not|don't)\b/i.test(request)
    && /^(?:(?:what(?:'s| is) (?:the )?(?:current )?weather (?:like )?in)|(?:what (?:are|is) (?:the )?latest (?:news|headlines) (?:on|about|from))|(?:latest (?:news|headlines) (?:on|about|from))) .+/i.test(request)) {
    return { kind: "web", query: request };
  }
  if (/^(?:list|show)(?: my| available)? (?:connected tools|tools|api tools)[.!?]?$/i.test(request)) return { kind: "connections" };
  const api = /^(?:call|use|run) (?:api|http tool) (.{1,80}?)(?: (\{[\s\S]*\}))?$/i.exec(request);
  if (!api) return null;
  if (api[1].includes("{") || (api[2]?.length ?? 0) > 4000) return { kind: "invalid", message: "Provide a tool name and a JSON object of arguments up to 4,000 characters." };
  try {
    const args = api[2] ? JSON.parse(api[2]) : {};
    if (!args || Array.isArray(args) || typeof args !== "object") return { kind: "invalid", message: "Tool arguments must be a JSON object." };
    return { kind: "http", name: api[1].trim(), args };
  } catch { return { kind: "invalid", message: "The tool arguments are invalid JSON." }; }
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
  return Boolean(text.length <= 600 && action && ["web", "github", "connections"].includes(action.kind));
}
