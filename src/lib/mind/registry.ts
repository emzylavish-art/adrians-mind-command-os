export type CapabilityStatus =
  | "ready"
  | "configured"
  | "live_verified"
  | "unconfigured"
  | "blocked"
  | "local_required"
  | "planned"
  | "paid_required";

export function isVerifiedCapability(status: CapabilityStatus): boolean {
  return status === "ready" || status === "live_verified";
}

export type Capability = {
  id: string;
  name: string;
  status: CapabilityStatus;
  why: string;
};

export const CAPABILITIES: Capability[] = [
  {
    id: "hyperbrowser",
    name: "Hyperbrowser hosted MCP",
    status: "unconfigured",
    why: "Hosted OAuth Streamable HTTP is available without a VPS. Connect an owner account to enable web search, fetch, crawl and extraction. Automatic agent access is limited to read-oriented web tools; browser tasks and interactive actions remain owner-approved.",
  },
  {
    id: "chat.grok",
    name: "Grok chat",
    status: "configured",
    why: "A server key is present. Fast, Expert, and Heavy select existing Grok models when you press Send. This record is not a live reply.",
  },
  {
    id: "chat.openai",
    name: "GPT",
    status: "unconfigured",
    why: "No OpenAI key is stored. It cannot be selected.",
  },
  {
    id: "chat.anthropic",
    name: "Claude",
    status: "unconfigured",
    why: "No Anthropic key is stored. It cannot be selected.",
  },
  {
    id: "chat.gemini",
    name: "Gemini",
    status: "unconfigured",
    why: "No Gemini key is stored. It cannot be selected.",
  },
  {
    id: "chat.openrouter",
    name: "OpenRouter",
    status: "unconfigured",
    why: "No OpenRouter key is stored. It is not a required gateway.",
  },
  {
    id: "chat.local",
    name: "Local model",
    status: "local_required",
    why: "Ollama is not installed here, and the HP EliteBook is not paired.",
  },
  {
    id: "policy",
    name: "Approval policy",
    status: "ready",
    why: "Delete and overwrite ask the owner even in Automatic mode. Emergency stop denies new actions.",
  },
  {
    id: "memory",
    name: "Memory",
    status: "ready",
    why: "Off for every new chat. Notes stay in this browser. Export is a hashed JSON file, not a cloud backup.",
  },
  {
    id: "supabase",
    name: "Dedicated database",
    status: "blocked",
    why: "DATABASE_URL is not set. The server uses a PGLite file on this machine. That is not cloud backup. Oak Bridge and BridgePoint are not used.",
  },
  {
    id: "rea",
    name: "REA",
    status: "blocked",
    why: "Pinned CLI rea-agents 6.8.0 runs, and doctor is not a healthy environment. inspect-artifact does not accept TypeScript. Hopper, Ghidra, IDA, JADX, and Kuna are not installed.",
  },
  {
    id: "pc",
    name: "PC control",
    status: "blocked",
    why: "The HP EliteBook is not paired. No commands are sent to it. Pairing lives under /api/mind/pairing and src/lib/mind/pairing/.",
  },
  {
    id: "research",
    name: "Research",
    status: "unconfigured",
    why: "The Research page can name a server search provider. This row does not prove a cited search succeeded. No search was run from this record.",
  },
  {
    id: "agents",
    name: "Local workspace lookup",
    status: "ready",
    why: "Three approved reads run on this device: projects, chats, and notes. Tests cover order and emergency stop. This does not plan with a model.",
  },
  {
    id: "agents.planner",
    name: "AI agent planner",
    status: "configured",
    why: "Bounded to three local reads: projects, chats, and notes. Fake-model tests cover success, bad arguments, denial, timeout, cancellation, tool failure, and the step limit. A live Grok tool call was not verified. It cannot use a shell, the network, or files.",
  },
  {
    id: "agents.worker",
    name: "Local agent worker",
    status: "ready",
    why: "Run worker once executes queued local reads and records events. It does not call a model. Tests cover approval, cancellation, leases, and one-level delegation.",
  },
  {
    id: "agents.hosted",
    name: "Hosted agent worker",
    status: "blocked",
    why: "No hosted worker is provisioned. Recording a hosted target does not start a remote process.",
  },
  {
    id: "browser.inspect",
    name: "Page inspect",
    status: "configured",
    why: "Open page can launch the local headless browser for an http(s) URL. The automated driver check used a local HTML document, not a public website, and the product button was not clicked.",
  },
  {
    id: "gmail",
    name: "Gmail",
    status: "unconfigured",
    why: "A Gmail authorization can be saved. This worker does not use it. Nothing is read or sent from this row.",
  },
  {
    id: "image",
    name: "Image studio",
    status: "paid_required",
    why: "Image generation is a paid API and has been used on the hosted account. This row is not a live balance.",
  },
  {
    id: "video",
    name: "Video studio",
    status: "paid_required",
    why: "Video generation is a paid API. It is not called.",
  },
  {
    id: "voice",
    name: "Voice",
    status: "configured",
    why: "When no separate speech key is set, voice uses the Grok model key. A session starts only when you press Speak. Production has not been checked.",
  },
  {
    id: "shell.palette",
    name: "Command palette",
    status: "ready",
    why: "Search jumps to chats, agents, runs, projects, files, and sections. It does not call a model.",
  },
  {
    id: "shell.pins",
    name: "Pins",
    status: "ready",
    why: "Pins stay in the browser workspace snapshot. They are not cloud backup.",
  },
  {
    id: "chat.router",
    name: "Chat tool routing",
    status: "ready",
    why: "Notion, Gmail, web search, media, and computer requests are refused before a model call. A direct local read runs here. An ordinary question still uses Grok only when you press Send.",
  },
  {
    id: "notion",
    name: "Notion",
    status: "unconfigured",
    why: "The server calls Notion only when NOTION_TOKEN is set. MCP is connected only after that server answers initialize and tools/list. No MCP URL is configured here.",
  },
  {
    id: "build.workspace",
    name: "Adrian Build",
    status: "blocked",
    why: "This page cannot edit a repository, run a terminal, or commit. No computer is paired.",
  },
  {
    id: "zapia",
    name: "Zapia / WhatsApp",
    status: "planned",
    why: "Not part of the first core.",
  },
];

export const FORBIDDEN_REFS = ["ybxowvzicirinpdcfyqe", "espmxiitzucooxblmnpr"] as const;

/** @deprecated Prefer pcCapabilityFromPairing(userId) from "@/lib/mind/pairing" for live state. */
export function pcCapabilityPlaceholder(): Capability {
  return CAPABILITIES.find((item) => item.id === "pc")!;
}
