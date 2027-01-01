export type TriggerMode = "slash" | "mention";

export interface ComposerTriggerItem {
  id: string;
  mode: TriggerMode;
  label: string;
  insertText: string;
  description: string;
  category: "Skills" | "Connectors" | "Tools" | "Workspace";
  keywords: string;
}

export interface ActiveTriggerMatch {
  mode: TriggerMode;
  query: string;
  start: number;
  end: number;
}

export const COMPOSER_TRIGGER_ITEMS: readonly ComposerTriggerItem[] = Object.freeze([
  // Slash commands (Skills & Tool Actions)
  {
    id: "slash-vercel-agent",
    mode: "slash",
    label: "/vercel-agent",
    insertText: "/vercel-agent ",
    description: "Vercel Agent — inspect deployments, previews, and production builds",
    category: "Skills",
    keywords: "vercel deploy production preview agent",
  },
  {
    id: "slash-vercel-cli",
    mode: "slash",
    label: "/vercel-cli",
    insertText: "/vercel-cli ",
    description: "Vercel CLI — preview, promote, and inspect project environments",
    category: "Skills",
    keywords: "vercel cli build logs env",
  },
  {
    id: "slash-vercel-connect",
    mode: "slash",
    label: "/vercel-connect",
    insertText: "Show me the [[connect:vercel]] card so I can connect Vercel ",
    description: "Vercel Connect — open interactive Vercel OAuth connection card",
    category: "Skills",
    keywords: "vercel connect oauth card link",
  },
  {
    id: "slash-connect",
    mode: "slash",
    label: "/connect",
    insertText: "Show me interactive connection cards for Google Drive, Notion, GitHub, and Vercel ",
    description: "Show interactive Connect cards for Drive, Notion, GitHub, Vercel, or MCP",
    category: "Tools",
    keywords: "connect card oauth plugin drive notion github vercel mcp",
  },
  {
    id: "slash-mcp",
    mode: "slash",
    label: "/mcp",
    insertText: "List all connected MCP servers and tools you can call right now ",
    description: "MCP Tools — inspect connected MCP servers and invoke read-only tools",
    category: "Tools",
    keywords: "mcp tools server connector call",
  },
  {
    id: "slash-drive",
    mode: "slash",
    label: "/drive",
    insertText: "Check my Google Drive files using connected tools (or show [[connect:google_drive]]) ",
    description: "Google Drive — search, inspect, and manage Drive files",
    category: "Tools",
    keywords: "google drive gdrive files folder upload",
  },
  {
    id: "slash-notion",
    mode: "slash",
    label: "/notion",
    insertText: "Search my Notion workspace using connected tools (or show [[connect:notion]]) ",
    description: "Notion — search and read Notion workspace pages and databases",
    category: "Tools",
    keywords: "notion pages notes docs workspace",
  },
  {
    id: "slash-github",
    mode: "slash",
    label: "/github",
    insertText: "Inspect my GitHub repositories and pull requests using connected tools ",
    description: "GitHub — inspect repos, branches, commits, and PRs",
    category: "Tools",
    keywords: "github git repo pr branch commit",
  },
  {
    id: "slash-gmail",
    mode: "slash",
    label: "/gmail",
    insertText: "Check my Gmail inbox using connected tools (or show [[connect:gmail]]) ",
    description: "Gmail — search and read messages from your inbox",
    category: "Tools",
    keywords: "gmail mail email inbox messages",
  },
  {
    id: "slash-calendar",
    mode: "slash",
    label: "/calendar",
    insertText: "Check my Google Calendar schedule using connected tools ",
    description: "Google Calendar — check upcoming schedule and events",
    category: "Tools",
    keywords: "google calendar schedule events meetings",
  },
  {
    id: "slash-colab",
    mode: "slash",
    label: "/colab",
    insertText: "Help me launch a Google Colab free GPU runtime and show [[connect:colab]] ",
    description: "Google Colab — generate GPU notebook and connect free T4/L4 runtime",
    category: "Skills",
    keywords: "colab gpu t4 notebook runtime tunnel",
  },
  {
    id: "slash-harnesses",
    mode: "slash",
    label: "/harnesses",
    insertText: "Check my local subscription CLI harnesses and show [[connect:harnesses]] ",
    description: "Subscription Harnesses — Claude Code, Codex, Gemini CLI, Ollama",
    category: "Skills",
    keywords: "claude codex gemini ollama cli subscription harness",
  },
  {
    id: "slash-memory",
    mode: "slash",
    label: "/memory",
    insertText: "Recall relevant context from the Cross-Surface Memory Spine ",
    description: "Memory Spine — recall shared context across Chat, Speak, Build, and Intelligence",
    category: "Workspace",
    keywords: "memory spine recall context notes",
  },
  {
    id: "slash-phone",
    mode: "slash",
    label: "/phone",
    insertText: "Check Phone Control App pairing status and show [[connect:phone_control]] ",
    description: "Phone Control — inspect Android/iOS Nyx pairing & safety tier status",
    category: "Workspace",
    keywords: "phone android ios nyx pairing safety stop",
  },
  {
    id: "slash-nuance",
    mode: "slash",
    label: "/nuance",
    insertText: "Prepare a live Nuance AI video session and show [[connect:nuance]] ",
    description: "Nuance AI — configure live interactive video call in Intelligence",
    category: "Workspace",
    keywords: "nuance emma sonia video call intelligence",
  },

  // @ Mentions (Connectors, Tools, and Surfaces)
  {
    id: "mention-vercel",
    mode: "mention",
    label: "@Vercel",
    insertText: "@Vercel ",
    description: "Reference Vercel deployments, previews, and tools",
    category: "Connectors",
    keywords: "vercel deploy preview production",
  },
  {
    id: "mention-drive",
    mode: "mention",
    label: "@Google Drive",
    insertText: "@Google Drive ",
    description: "Reference files and folders in Google Drive",
    category: "Connectors",
    keywords: "google drive gdrive files docs",
  },
  {
    id: "mention-notion",
    mode: "mention",
    label: "@Notion",
    insertText: "@Notion ",
    description: "Reference Notion pages, wikis, and databases",
    category: "Connectors",
    keywords: "notion docs notes wiki",
  },
  {
    id: "mention-github",
    mode: "mention",
    label: "@GitHub",
    insertText: "@GitHub ",
    description: "Reference repositories, issues, commits, and pull requests",
    category: "Connectors",
    keywords: "github git repo pr",
  },
  {
    id: "mention-gmail",
    mode: "mention",
    label: "@Gmail",
    insertText: "@Gmail ",
    description: "Reference Gmail inbox threads and messages",
    category: "Connectors",
    keywords: "gmail mail email inbox",
  },
  {
    id: "mention-calendar",
    mode: "mention",
    label: "@Google Calendar",
    insertText: "@Google Calendar ",
    description: "Reference upcoming events and calendar availability",
    category: "Connectors",
    keywords: "calendar schedule events",
  },
  {
    id: "mention-slack",
    mode: "mention",
    label: "@Slack",
    insertText: "@Slack ",
    description: "Reference Slack workspace channels and updates",
    category: "Connectors",
    keywords: "slack channels messages",
  },
  {
    id: "mention-mcp",
    mode: "mention",
    label: "@MCP Tools",
    insertText: "@MCP Tools ",
    description: "Reference connected Model Context Protocol servers and tools",
    category: "Tools",
    keywords: "mcp tools server connector",
  },
  {
    id: "mention-colab",
    mode: "mention",
    label: "@Google Colab",
    insertText: "@Google Colab ",
    description: "Reference your Colab GPU notebook bridge",
    category: "Tools",
    keywords: "colab gpu notebook python",
  },
  {
    id: "mention-memory",
    mode: "mention",
    label: "@Memory Spine",
    insertText: "@Memory Spine ",
    description: "Reference shared cross-surface memories and notes",
    category: "Workspace",
    keywords: "memory spine context history",
  },
  {
    id: "mention-phone",
    mode: "mention",
    label: "@Phone Control",
    insertText: "@Phone Control ",
    description: "Reference paired Android/iOS Phone Control App",
    category: "Workspace",
    keywords: "phone android ios nyx device",
  },
  {
    id: "mention-browser",
    mode: "mention",
    label: "@Browser",
    insertText: "@Browser ",
    description: "Inspect a live web page via verified read-only browser tools",
    category: "Tools",
    keywords: "browser web url hyperbrowser",
  },
]);

/**
 * Detect an active `/` or `@` trigger immediately preceding the caret.
 * Requires the trigger to appear at index 0 or right after whitespace so
 * URLs like `https://...` and emails like `name@domain.com` never trigger.
 */
export function detectComposerTrigger(text: string, cursorPos: number): ActiveTriggerMatch | null {
  if (!text || cursorPos <= 0) return null;
  const safePos = Math.min(cursorPos, text.length);
  const before = text.slice(0, safePos);
  const match = /(?:^|\s)([/@])([^\s/@]{0,40})$/.exec(before);
  if (!match) return null;
  const symbol = match[1];
  const query = match[2] ?? "";
  const triggerOffset = match[0].lastIndexOf(symbol);
  const start = match.index + triggerOffset;
  return {
    mode: symbol === "/" ? "slash" : "mention",
    query,
    start,
    end: safePos,
  };
}

export function filterComposerTriggers(mode: TriggerMode, query: string, limit = 7): ComposerTriggerItem[] {
  const q = query.trim().toLowerCase();
  const pool = COMPOSER_TRIGGER_ITEMS.filter((item) => item.mode === mode);
  if (!q) return pool.slice(0, limit);
  const scored = pool
    .map((item) => {
      const labelLow = item.label.toLowerCase();
      const hay = `${labelLow} ${item.description.toLowerCase()} ${item.keywords.toLowerCase()}`;
      let score = 0;
      if (labelLow.startsWith(`/${q}`) || labelLow.startsWith(`@${q}`)) score = 3;
      else if (labelLow.includes(q)) score = 2;
      else if (hay.includes(q)) score = 1;
      return { item, score };
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((row) => row.item);
}

export function applyComposerTriggerSelection(
  text: string,
  match: ActiveTriggerMatch,
  item: ComposerTriggerItem,
): { nextText: string; nextCursor: number } {
  const before = text.slice(0, match.start);
  const after = text.slice(match.end);
  const nextText = `${before}${item.insertText}${after}`;
  const nextCursor = before.length + item.insertText.length;
  return { nextText, nextCursor };
}
