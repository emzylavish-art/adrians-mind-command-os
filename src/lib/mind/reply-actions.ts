import { splitBlocks } from "./blocks.ts";
import { capabilityMenuLines } from "./frontier-2031.ts";

export type ReplyAction = "copy" | "read-aloud" | "stop-playback" | "regenerate" | "stop-generating" | "sources" | "feedback" | "more";
export type ReplySource = { href: string; label: string };

export function replyActions(input: { role: "user" | "assistant"; busy: boolean; speaking: boolean; hasSources: boolean }): ReplyAction[] {
  if (input.role !== "assistant") return ["copy"];
  const primary: ReplyAction[] = ["copy", input.speaking ? "stop-playback" : "read-aloud", input.busy ? "stop-generating" : "regenerate"];
  const secondary: ReplyAction[] = [];
  if (input.hasSources) secondary.push("sources");
  secondary.push("feedback", "more");
  return [...primary, ...secondary];
}

export function replySourceLinks(text: string): ReplySource[] {
  if (/no citations were created/i.test(text)) return [];
  const destinations = new Map<string, string>();
  for (const block of splitBlocks(text)) {
    if (block.kind !== "text") continue;
    const prose = block.text.replace(/`[^`]*`/g, "").replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi, (_match, label: string, url: string) => {
      destinations.set(url, label.trim() || url);
      return "";
    });
    for (const match of prose.matchAll(/https?:\/\/[^\s)>\]]+/gi)) {
      const href = match[0].replace(/[.,;]+$/, "");
      if (!destinations.has(href)) destinations.set(href, href);
    }
  }
  return [...destinations.entries()].map(([href, label]) => ({ href, label }));
}

export function replyHasSources(text: string): boolean {
  return replySourceLinks(text).length > 0;
}

export function replyCapabilityLines(): string[] {
  return capabilityMenuLines();
}
