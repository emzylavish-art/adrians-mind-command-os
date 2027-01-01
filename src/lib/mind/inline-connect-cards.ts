export type InlineConnectKind = "oauth" | "panel";

export interface InlineConnectCardSpec {
  id: string;
  title: string;
  description: string;
  kind: InlineConnectKind;
  /** Live OAuth connector slug for /api/mind/oauth/<slug>/{start,status}. */
  oauthSlug?: string;
  /** Live status API endpoint when kind === "panel" (optional). */
  statusEndpoint?: string;
  /** In-app navigation target when kind === "panel" or when OAuth needs Settings. */
  settingsHref: string;
  /** Short badge glyph/monogram fallback when no SVG asset is loaded. */
  badge: string;
  /** Accent tint token class suffix. */
  accent: "drive" | "notion" | "github" | "gmail" | "calendar" | "slack" | "vercel" | "mcp" | "colab" | "gold";
}

export const INLINE_CONNECT_CATALOG: Readonly<Record<string, InlineConnectCardSpec>> = Object.freeze({
  google_drive: {
    id: "google_drive",
    title: "Google Drive",
    description: "Read, search, and manage files in Google Drive",
    kind: "oauth",
    oauthSlug: "google_drive",
    settingsHref: "/?section=settings&pane=connections",
    badge: "GD",
    accent: "drive",
  },
  notion: {
    id: "notion",
    title: "Notion",
    description: "Connect Mind OS to your Notion workspace pages and databases",
    kind: "oauth",
    oauthSlug: "notion",
    settingsHref: "/?section=settings&pane=connections",
    badge: "N",
    accent: "notion",
  },
  github: {
    id: "github",
    title: "GitHub",
    description: "Inspect repositories, branches, pull requests, and workflows",
    kind: "oauth",
    oauthSlug: "github",
    settingsHref: "/?section=settings&pane=connections",
    badge: "GH",
    accent: "github",
  },
  gmail: {
    id: "gmail",
    title: "Gmail",
    description: "Search and read threads in your connected Gmail inbox",
    kind: "oauth",
    oauthSlug: "gmail",
    settingsHref: "/?section=settings&pane=connections",
    badge: "M",
    accent: "gmail",
  },
  google_calendar: {
    id: "google_calendar",
    title: "Google Calendar",
    description: "Check schedules and upcoming events in Google Calendar",
    kind: "oauth",
    oauthSlug: "google_calendar",
    settingsHref: "/?section=settings&pane=connections",
    badge: "GC",
    accent: "calendar",
  },
  slack: {
    id: "slack",
    title: "Slack",
    description: "Read workspace channels and messages from Slack",
    kind: "oauth",
    oauthSlug: "slack",
    settingsHref: "/?section=settings&pane=connections",
    badge: "SL",
    accent: "slack",
  },
  vercel: {
    id: "vercel",
    title: "Vercel",
    description: "Inspect Vercel projects, preview builds, and deployments",
    kind: "oauth",
    oauthSlug: "vercel",
    settingsHref: "/?section=settings&pane=connections",
    badge: "▲",
    accent: "vercel",
  },
  youtube: {
    id: "youtube",
    title: "YouTube",
    description: "Search channels, playlists, and video transcripts",
    kind: "oauth",
    oauthSlug: "youtube",
    settingsHref: "/?section=settings&pane=connections",
    badge: "YT",
    accent: "gmail",
  },
  hyperbrowser: {
    id: "hyperbrowser",
    title: "Hyperbrowser",
    description: "Inspect live web pages through verified read-only MCP tools",
    kind: "oauth",
    oauthSlug: "hyperbrowser",
    settingsHref: "/?section=settings&pane=connections",
    badge: "HB",
    accent: "mcp",
  },
  mcp: {
    id: "mcp",
    title: "MCP Servers & Tools",
    description: "Connect custom Model Context Protocol servers and inspect live tools",
    kind: "panel",
    settingsHref: "/?section=settings&pane=connections",
    badge: "MCP",
    accent: "mcp",
  },
  colab: {
    id: "colab",
    title: "Google Colab GPU Runtime",
    description: "Generate a Colab notebook and bridge a free T4/L4 GPU tunnel into Mind OS",
    kind: "panel",
    statusEndpoint: "/api/mind/colab",
    settingsHref: "/?section=settings&pane=providers",
    badge: "CO",
    accent: "colab",
  },
  harnesses: {
    id: "harnesses",
    title: "Subscription CLI Harnesses",
    description: "Use official local Claude Code, Codex, Gemini CLI, or Ollama subscriptions",
    kind: "panel",
    statusEndpoint: "/api/mind/harnesses",
    settingsHref: "/?section=settings&pane=providers",
    badge: "CLI",
    accent: "gold",
  },
  nuance: {
    id: "nuance",
    title: "Nuance AI Live Video",
    description: "Add your Nuance API key for live interactive video calls in Intelligence",
    kind: "panel",
    settingsHref: "/?section=intelligence",
    badge: "NV",
    accent: "gold",
  },
  phone_control: {
    id: "phone_control",
    title: "Phone Control App (Nyx)",
    description: "Pair Android/iOS companion with 3-tier fail-closed safety and Emergency Stop",
    kind: "panel",
    statusEndpoint: "/api/mind/pairing/manifest",
    settingsHref: "/?section=settings&pane=devices",
    badge: "PH",
    accent: "gold",
  },
});

const ALIAS_MAP: Readonly<Record<string, string>> = Object.freeze({
  gdrive: "google_drive",
  "google-drive": "google_drive",
  drive: "google_drive",
  "notion-ai": "notion",
  gh: "github",
  mail: "gmail",
  email: "gmail",
  gcalendar: "google_calendar",
  "google-calendar": "google_calendar",
  calendar: "google_calendar",
  "mcp-servers": "mcp",
  "custom-mcp": "mcp",
  tools: "mcp",
  "google-colab": "colab",
  "cli-harnesses": "harnesses",
  subscriptions: "harnesses",
  "nuance-ai": "nuance",
  emma: "nuance",
  "phone-control": "phone_control",
  "phone-app": "phone_control",
  nyx: "phone_control",
});

export function resolveInlineConnectSpec(rawId: string): InlineConnectCardSpec | null {
  const normalized = rawId.trim().toLowerCase().replace(/\s+/g, "_");
  if (!normalized) return null;
  const canonical = ALIAS_MAP[normalized] ?? normalized;
  return INLINE_CONNECT_CATALOG[canonical] ?? null;
}

export type InlineConnectSegment =
  | { kind: "text"; text: string }
  | { kind: "card"; spec: InlineConnectCardSpec; reason?: string };

// Supports both `[[connect:google_drive]]`, `[[connect:notion|Sync roadmap]]`,
// and `<plugin-card catalog-id="gdrive"></plugin-card>` (or self-closing).
const CONNECT_DIRECTIVE_RE =
  /\[\[connect:([a-zA-Z0-9_-]+)(?:\|([^\]\n]{1,180}))?\]\]|<plugin-card\s+catalog-id=["']([a-zA-Z0-9_-]+)["']\s*(?:\/>|>\s*<\/plugin-card>)/g;

export function hasInlineConnectDirective(text: string): boolean {
  if (!text) return false;
  CONNECT_DIRECTIVE_RE.lastIndex = 0;
  return CONNECT_DIRECTIVE_RE.test(text);
}

export function parseInlineConnectSegments(text: string): InlineConnectSegment[] {
  if (!text) return [];
  const segments: InlineConnectSegment[] = [];
  const re = new RegExp(CONNECT_DIRECTIVE_RE.source, "g");
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    const rawId = match[1] ?? match[3] ?? "";
    const reason = match[2]?.trim() || undefined;
    const spec = resolveInlineConnectSpec(rawId);
    if (!spec) continue;

    if (match.index > lastIndex) {
      const before = text.slice(lastIndex, match.index);
      if (before.trim().length > 0) {
        segments.push({ kind: "text", text: before });
      }
    }
    segments.push({ kind: "card", spec, ...(reason ? { reason } : {}) });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    const tail = text.slice(lastIndex);
    if (tail.trim().length > 0 || segments.length === 0) {
      segments.push({ kind: "text", text: tail });
    }
  }

  return segments.length > 0 ? segments : [{ kind: "text", text }];
}
