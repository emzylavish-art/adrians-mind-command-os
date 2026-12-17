export type RemoteListing = {
  id: string;
  title: string;
  description: string;
  /** Publisher's own product or account site; never silently replaced by GitHub. */
  website: string;
  /** Separate source repository URL, when the registry publishes one. */
  repository: string;
  /** Only populated when an official account entry URL is verified. */
  accountUrl: string;
  logo: string;
  endpoints: string[];
};

export type PublisherConnector = {
  title: string;
  keywords: string;
  category: string;
  logo: string;
  endpoint: string;
  website: string;
  description: string;
  repository?: string;
  accountUrl?: string;
};

export type ApiListing = {
  id: string;
  title: string;
  category: string;
  logo: string;
  specification: string;
  description?: string;
  version?: string;
};

export const registryOrigin = "https://registry.modelcontextprotocol.io";
/** Fallback to the publisher's own favicon when a reviewed vector logo is unavailable. */
export function officialFaviconUrl(raw: string | undefined): string {
  if (!raw) return "";
  try { const url = new URL(raw); if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".")) return ""; return new URL("/favicon.ico", url.origin).href; }
  catch { return ""; }
}

/** GitHub component listings use the actual publisher profile image as a fallback. */
export function componentPublisherImage(raw: string | undefined): string {
  if (!raw) return "";
  try { const url = new URL(raw); if (url.protocol !== "https:" || url.hostname !== "github.com") return officialFaviconUrl(raw); const owner = url.pathname.split("/").filter(Boolean)[0]; return owner && /^[A-Za-z0-9-]{1,39}$/.test(owner) ? `https://github.com/${owner}.png?size=96` : ""; }
  catch { return ""; }
}
export type DirectoryOauthName = "Notion" | "GitHub" | "Vercel" | "Gmail" | "Google Drive" | "Google Calendar" | "YouTube" | "Hyperbrowser";
export type DirectoryModelName = "OpenAI" | "Gemini" | "OpenRouter" | "Claude" | "Grok" | "Groq" | "Nemotron";
export type DirectorySetupMethod =
  | { kind: "oauth"; name: DirectoryOauthName }
  | { kind: "provider"; name: DirectoryModelName }
  | { kind: "mcp"; endpoint?: string };

/** Native setup is explicit; unknown and future listings fall back to manual MCP setup. */
export const DIRECTORY_SETUP_METHODS: Readonly<Record<string, DirectorySetupMethod>> = {
  "Vercel": { kind: "oauth", name: "Vercel" }, "GitHub": { kind: "oauth", name: "GitHub" },
  "Notion": { kind: "oauth", name: "Notion" }, "Gmail": { kind: "oauth", name: "Gmail" },
  "Google Drive": { kind: "oauth", name: "Google Drive" }, "Google Calendar": { kind: "oauth", name: "Google Calendar" },
  "YouTube": { kind: "oauth", name: "YouTube" },
  "Hyperbrowser": { kind: "oauth", name: "Hyperbrowser" },
  "OpenAI API": { kind: "provider", name: "OpenAI" }, "Gemini": { kind: "provider", name: "Gemini" },
  "OpenRouter": { kind: "provider", name: "OpenRouter" }, "Nemotron": { kind: "provider", name: "Nemotron" },
  "Claude": { kind: "provider", name: "Claude" }, "Grok": { kind: "provider", name: "Grok" }, "Groq": { kind: "provider", name: "Groq" },
  "Supabase": { kind: "mcp", endpoint: "https://mcp.supabase.com/mcp?read_only=true" },
  "Cloudflare": { kind: "mcp", endpoint: "https://mcp.cloudflare.com/mcp" },
};

export function directorySetupMethod(title: string, endpoint?: string): DirectorySetupMethod {
  const registered = DIRECTORY_SETUP_METHODS[title];
  return registered?.kind === "mcp" && endpoint ? { ...registered, endpoint } : registered ?? { kind: "mcp", endpoint };
}

/** Explicitly selectable discovery entry, not a credential or a silent replacement for older selections. */
export const NEMOTRON_TEST_MODEL = "nvidia/nemotron-3.5-lightning:free";

/** Match publisher host identity, not a user-editable display label. */
export function knownBrandLogo(host: string | undefined): string {
  if (!host) return "";
  let name: string;
  try { name = new URL(host.includes("://") ? host : "https://" + host).hostname.toLowerCase(); } catch { return ""; }
  const brands: Record<string, string> = {
    "api.openai.com": "openai", "openai.com": "openai", "chatgpt.com": "openai",
    "api.anthropic.com": "claude", "anthropic.com": "claude", "claude.ai": "claude",
    "api.x.ai": "grok", "x.ai": "grok", "grok.com": "grok",
    "api.groq.com": "groq", "groq.com": "groq",
    "generativelanguage.googleapis.com": "gemini", "aistudio.google.com": "gemini", "gemini.google.com": "gemini",
    "openrouter.ai": "openrouter", "api.github.com": "github", "github.com": "github",
    "api.notion.com": "notion", "notion.so": "notion", "www.notion.so": "notion",
    "mcp.vercel.com": "vercel", "api.vercel.com": "vercel", "vercel.com": "vercel",
    "mcp.supabase.com": "supabase", "supabase.com": "supabase",
    "mcp.cloudflare.com": "cloudflare", "api.cloudflare.com": "cloudflare", "cloudflare.com": "cloudflare",
    "gmail.googleapis.com": "gmail", "drive.google.com": "drive", "calendar.google.com": "calendar",
    "www.googleapis.com": "", "slack.com": "slack", "api.slack.com": "slack",
    "youtube.com": "youtube", "www.youtube.com": "youtube", "nvidia.com": "nvidia", "www.nvidia.com": "nvidia",
  };
  Object.assign(brands, {"mastercard.com":"catalog/mastercard","apple.com":"catalog/apple","xero.com":"catalog/xero","vonage.com":"catalog/vonage","ticketmaster.com":"catalog/ticketmaster","nasa.gov":"catalog/nasa","digitalocean.com":"catalog/digitalocean","airbyte.local":"catalog/airbyte","airbyte.com":"catalog/airbyte","telegram.org":"catalog/telegram","redhat.com":"catalog/redhat","redhat.local":"catalog/redhat"});
  Object.assign(brands, {"dropbox.com":"catalog/dropbox","api.dropboxapi.com":"catalog/dropbox","hubspot.com":"catalog/hubspot","api.hubapi.com":"catalog/hubspot","stripe.com":"catalog/stripe","api.stripe.com":"catalog/stripe","shopify.com":"catalog/shopify","analytics.google.com":"catalog/googleanalytics","analyticsdata.googleapis.com":"catalog/googleanalytics","analyticsadmin.googleapis.com":"catalog/googleanalytics","searchconsole.googleapis.com":"catalog/googlesearchconsole","tailscale.com":"catalog/tailscale","api.tailscale.com":"catalog/tailscale","elevenlabs.io":"catalog/elevenlabs","api.elevenlabs.io":"catalog/elevenlabs","zoom.us":"catalog/zoom","api.zoom.us":"catalog/zoom"});
  const exactAssets: Record<string, string> = {
    "canva.com": "/brand/logos/canva.ico",
    "www.canva.com": "/brand/logos/canva.ico",
    "higgsfield.ai": "/brand/logos/higgsfield.png",
    "www.higgsfield.ai": "/brand/logos/higgsfield.png",
  };
  if (exactAssets[name]) return exactAssets[name];
  const mark = Object.hasOwn(brands, name) ? brands[name] : undefined;
  return mark ? "/brand/logos/" + mark + ".svg" : "";
}

/** Published endpoints, not installed connectors. Both providers require their own OAuth setup. */
export const publisherConnectors: PublisherConnector[] = [
  { title: "Canva", keywords: "design presentation graphic creative", category: "Creativity", logo: "/brand/logos/canva.ico", endpoint: "https://api.canva.com/connect/v1/mcp", website: "https://www.canva.dev/docs/apps/mcp/access/", description: "Search, create and edit designs. Canva requires a registered developer app and individual authorization." },
  { title: "Higgsfield", keywords: "creative image video generation media", category: "Creativity", logo: "/brand/logos/higgsfield.png", endpoint: "https://mcp.higgsfield.ai/mcp", website: "https://higgsfield.ai/mcp", description: "Generate images and videos using your Higgsfield account. Provider authorization and credits are required." },
  {"title":"Dropbox","keywords":"Dropbox Productivity File storage, document search and sharing.","category":"Productivity","logo":"/brand/logos/catalog/dropbox.svg","endpoint":"","website":"https://developers.dropbox.com/","description":"File storage, document search and sharing."},
  {"title":"HubSpot","keywords":"HubSpot Marketing CRM, sales and marketing workflows.","category":"Marketing","logo":"/brand/logos/catalog/hubspot.svg","endpoint":"","website":"https://developers.hubspot.com/","description":"CRM, sales and marketing workflows."},
  {"title":"Stripe","keywords":"Stripe Finance Payment and billing APIs. Financial writes require separate approval.","category":"Finance","logo":"/brand/logos/catalog/stripe.svg","endpoint":"","website":"https://docs.stripe.com/api","description":"Payment and billing APIs. Financial writes require separate approval."},
  {"title":"Shopify","keywords":"Shopify Commerce Store catalogue, orders and commerce operations.","category":"Commerce","logo":"/brand/logos/catalog/shopify.svg","endpoint":"","website":"https://shopify.dev/docs/api","description":"Store catalogue, orders and commerce operations."},
  {"title":"Google Analytics","keywords":"Google Analytics Analytics Reports and analytics data.","category":"Analytics","logo":"/brand/logos/catalog/googleanalytics.svg","endpoint":"","website":"https://developers.google.com/analytics","description":"Reports and analytics data."},
  {"title":"Google Search Console","keywords":"Google Search Console Analytics Website search performance and indexing information.","category":"Analytics","logo":"/brand/logos/catalog/googlesearchconsole.svg","endpoint":"","website":"https://developers.google.com/webmaster-tools","description":"Website search performance and indexing information."},
  {"title":"Tailscale","keywords":"Tailscale Developer Private network management with scoped authorization.","category":"Developer","logo":"/brand/logos/catalog/tailscale.svg","endpoint":"","website":"https://tailscale.com/kb/1134/api","description":"Private network management with scoped authorization."},
  {"title":"ElevenLabs","keywords":"ElevenLabs Creativity Speech synthesis, audio and voice services.","category":"Creativity","logo":"/brand/logos/catalog/elevenlabs.svg","endpoint":"","website":"https://elevenlabs.io/docs","description":"Speech synthesis, audio and voice services."},
  {"title":"Zoom","keywords":"Zoom Communication Meeting and scheduling integrations.","category":"Communication","logo":"/brand/logos/catalog/zoom.svg","endpoint":"","website":"https://developers.zoom.us/docs/","description":"Meeting and scheduling integrations."},
  {"title":"Hyperbrowser","keywords":"hyperbrowser hyper browser hyperbroswer cloud browser browser sessions Playwright Puppeteer CDP screenshots","category":"Browser automation","logo":"https://www.hyperbrowser.ai/favicon.ico","endpoint":"","website":"https://www.hyperbrowser.ai/","accountUrl":"https://app.hyperbrowser.ai/signup","description":"Hosted Chrome sessions through the Hyperbrowser Cloud API. Connect with an owner-scoped encrypted API key in Settings → Browser; sessions run in Hyperbrowser cloud without a separate VPS. This is a browser runtime, not an automatically callable MCP server."},
  {"title":"Hyperbrowser MCP (local stdio)","keywords":"hyperbrowser hyper browser mcp local stdio npx hyperbrowser-mcp scrape crawl webpage screenshot browser agent","category":"Browser automation","logo":"https://www.hyperbrowser.ai/favicon.ico","endpoint":"","website":"https://www.hyperbrowser.ai/","repository":"https://github.com/hyperbrowserai/mcp","accountUrl":"https://app.hyperbrowser.ai/signup","description":"Hyperbrowser's MCP server exposes webpage scraping, crawling, structured extraction and browser-agent tools. It runs locally over stdio with a Hyperbrowser API key; create or sign in to an account, then use a reviewed local stdio bridge before tools can run."},
  {"title":"Tiny Browser (Chrome extension bridge)","keywords":"tiny browser tiny-browser browser automation Chrome extension local HTTP REST WebSocket bridge screenshot","category":"Browser automation","logo":"https://github.com/TheAdamLabs.png?size=96","endpoint":"","website":"https://github.com/TheAdamLabs/tiny-browser","description":"Chrome extension plus a local Node HTTP/WebSocket bridge and CLI that can control a browser tab. Requires local installation, a running bridge on the same computer and shell access for its CLI; it is not a hosted service or remote MCP endpoint."},
  {"title":"Browserbase MCP","keywords":"browserbase cloud browser automation Playwright Stagehand MCP screenshots","category":"Browser automation","logo":"https://www.browserbase.com/favicon.ico","endpoint":"","website":"https://www.browserbase.com/mcp","description":"Official hosted MCP for cloud browser automation, web interaction and screenshots. Requires a Browserbase API key; configure the credential using a supported secret flow before connecting."},
  {"title":"Playwright","keywords":"playwright browser automation testing screenshots Chromium Firefox WebKit","category":"Browser automation","logo":"https://playwright.dev/img/playwright-logo.svg","endpoint":"","website":"https://playwright.dev/","description":"Open-source browser automation and end-to-end testing library. A local or managed browser runtime and an approved adapter are required; package discovery does not install or expose shell execution."},
] as const;

export function normalizeDirectoryQuery(query: string) {
  return query.trim().toLowerCase().replace(/\bsuperbase\b/g, "supabase").replace(/\bhyperbroswer\b/g, "hyperbrowser").replace(/\s+/g, " ");
}
export function directoryMatches(query: string, ...fields: string[]) {
  const text = fields.join(" ").toLowerCase();
  return normalizeDirectoryQuery(query).split(" ").every(term => text.includes(term));
}
export function apiCategoryNames(category: string) {
  return [...new Set(category.split(",").map(value => value.trim()).filter(value => value.length > 1))];
}
export function groupApiListings(items: readonly ApiListing[]) {
  const groups = new Map<string, ApiListing[]>();
  for (const item of items) {
    const domain = item.id.split(":")[0].toLowerCase();
    const existing = groups.get(domain) || [];
    existing.push(item);
    groups.set(domain, existing);
  }
  return [...groups].map(([domain, specifications]) => ({
    domain, specifications, logo: knownBrandLogo(domain) || specifications.find(row => row.logo)?.logo || officialFaviconUrl("https://" + domain),
  }));
}
export const curatedConnectors = [
  { title: "Hyperbrowser", keywords: "hyperbrowser browser automation cloud browser playwright sessions extraction scraping", logo: "https://www.hyperbrowser.ai/favicon.ico", description: "Discover cloud browser sessions, automation and web extraction. A dedicated account and reviewed server-side adapter are required before execution.", endpoint: "", website: "https://www.hyperbrowser.ai/" },
  { title: "Browserless", keywords: "browserless browser automation chromium playwright puppeteer remote browser", logo: "https://www.browserless.io/favicon.ico", description: "Discover hosted Chromium and browser automation APIs. Listing only; account authorization and a reviewed browser adapter are required before execution.", endpoint: "", website: "https://www.browserless.io/" },
  { title: "Supabase", keywords: "superbase database postgres", logo: "supabase", description: "Inspect database projects with a scoped access token.", endpoint: "https://mcp.supabase.com/mcp?read_only=true", website: "https://supabase.com/docs/guides/ai-tools/mcp" },
  { title: "Vercel", keywords: "hosting deployments web", logo: "vercel", description: "Connect your Vercel account with OAuth to browse projects and deployments, then let AI use the tools your account authorizes.", endpoint: "", website: "https://vercel.com/docs/agent-resources/vercel-mcp" },
  { title: "Cloudflare", keywords: "workers DNS R2 developer", logo: "cloudflare", description: "Access account tools using a scoped Cloudflare API token.", endpoint: "https://mcp.cloudflare.com/mcp", website: "https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/" },
  { title: "OpenAI API", keywords: "chatgpt models api key model provider", logo: "openai", description: "Choose a model using your OpenAI API account.", endpoint: "", website: "https://platform.openai.com/api-keys" },
  { title: "GitHub", keywords: "git repository source control branches pull requests", logo: "github", description: "Grant access to selected repositories and review what the account can read or change.", endpoint: "", website: "https://docs.github.com/apps/oauth-apps" },
  { title: "Notion", keywords: "workspace pages knowledge productivity", logo: "notion", description: "Select a Notion workspace and authorize the pages you want to use.", endpoint: "", website: "https://developers.notion.com/docs/authorization" },
  { title: "Gmail", keywords: "communication email inbox messages", logo: "gmail", description: "Authorize your mailbox to use supported mail operations.", endpoint: "", website: "https://developers.google.com/workspace/gmail/api/guides" },
  { title: "Google Drive", keywords: "workspace productivity documents files storage", logo: "drive", description: "Choose an account to access supported Drive operations.", endpoint: "", website: "https://developers.google.com/workspace/drive/api/guides/about-sdk" },
  { title: "Google Calendar", keywords: "workspace productivity scheduling events meetings", logo: "calendar", description: "Authorize access to your calendar.", endpoint: "", website: "https://developers.google.com/workspace/calendar/api/guides/overview" },
  { title: "YouTube", keywords: "creative video media search", logo: "youtube", description: "Connect your Google account for supported YouTube operations.", endpoint: "", website: "https://developers.google.com/youtube/v3" },
  { title: "Gemini", keywords: "google ai studio models free provider developer", logo: "gemini", description: "Use a Gemini API key from an eligible free-tier project. Model access depends on quota and billing.", endpoint: "", website: "https://aistudio.google.com/apikey" },
  { title: "OpenRouter", keywords: "model provider free api openrouter", logo: "openrouter", description: "Connect your own OpenRouter key and select a supported free model.", endpoint: "", website: "https://openrouter.ai/settings/keys" },
  { title: "Nemotron", keywords: "nvidia nemotron free model openrouter reasoning coding tools", logo: "nvidia", description: "NVIDIA Nemotron 3.5 Lightning via OpenRouter. Free quota and provider data terms apply; use non-sensitive test prompts.", endpoint: "", website: "https://openrouter.ai/nvidia/nemotron-3.5-lightning:free" },
  { title: "Claude", keywords: "anthropic language model provider api", logo: "claude", description: "Connect your own Anthropic API credential and select a supported model.", endpoint: "", website: "https://console.anthropic.com/settings/keys" },
  { title: "Grok", keywords: "xai x.ai model provider api", logo: "grok", description: "Connect a separate xAI API credential. Your chat subscription does not supply API credit.", endpoint: "", website: "https://console.x.ai/" },
  { title: "Groq", keywords: "groq llama models inference api key model provider", logo: "groq", description: "Connect your own Groq API credential and choose a model from its discovered catalogue.", endpoint: "", website: "https://console.groq.com/keys" },
] as const;

export function registryPageUrl(query: string, cursor = "", updatedSince?: string) {
  query = normalizeDirectoryQuery(query);
  const url = new URL("/v0.1/servers", registryOrigin);
  url.searchParams.set("version", "latest");
  url.searchParams.set("limit", "20");
  if (query.trim()) url.searchParams.set("search", query.trim().slice(0, 200));
  if (cursor) url.searchParams.set("cursor", cursor);
  if (updatedSince && Number.isFinite(Date.parse(updatedSince))) url.searchParams.set("updated_since", new Date(updatedSince).toISOString());
  return url;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function text(value: unknown, limit: number) {
  return typeof value === "string" ? value.slice(0, limit) : "";
}

function publicUrl(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 2048 || /[{}]/.test(raw)) return "";
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".") ||
      /(^|\.)(localhost|local|internal|test|invalid)$/.test(url.hostname) || /^[\d.]+$/.test(url.hostname)) return "";
    return url.href;
  } catch {
    return "";
  }
}

function registryLogo(raw: unknown, id: string) {
  if (!Array.isArray(raw)) return "";
  const namespace = id.split("/")[0].split(".").reverse().join(".").toLowerCase();
  for (const entry of raw) {
    const src = publicUrl(record(entry).src);
    if (!src) continue;
    const host = new URL(src).hostname;
    const publisherHosted = namespace.includes(".") && (host === namespace || host.endsWith("." + namespace));
    const githubNamespace = /^io\.github\.([a-z0-9-]+)\//i.exec(id)?.[1]?.toLowerCase();
    const segments = new URL(src).pathname.toLowerCase().split("/").filter(Boolean);
    const githubAsset = Boolean(githubNamespace) && (
      (host === "raw.githubusercontent.com" || host === "github.com") && segments[0] === githubNamespace
      || host === "cdn.jsdelivr.net" && segments[0] === "gh" && segments[1] === githubNamespace
    );
    if (publisherHosted || githubAsset) return src;
  }
  return "";
}

export function parseRegistryPage(value: unknown): { items: RemoteListing[]; cursor: string } {
  const response = record(value);
  if (!Array.isArray(response.servers)) throw new Error("Invalid registry response");
  const items: RemoteListing[] = [];
  for (const item of response.servers) {
    const entry = record(item);
    const meta = record(record(entry._meta)["io.modelcontextprotocol.registry/official"]);
    const server = record(entry.server);
    const id = text(server.name, 255);
    if (!id || meta.status !== "active" || meta.isLatest === false) continue;
    const endpoints = new Set<string>();
    for (const remote of Array.isArray(server.remotes) ? server.remotes : []) {
      const { type, url, headers } = record(remote);
      const endpoint = publicUrl(url);
      // MindOS's connection form supports HTTPS and an optional bearer credential.
      const unsupportedHeaders = Array.isArray(headers) && headers.some(h => record(h).isRequired === true && String(record(h).name).toLowerCase() !== "authorization");
      if (type === "streamable-http" && endpoint && !unsupportedHeaders) endpoints.add(endpoint);
    }
    const publisherWebsite = publicUrl(server.websiteUrl);
    const repositoryUrl = publicUrl(record(server.repository).url);
    const website = publisherWebsite;
    const publisherLogo = publisherWebsite
      ? officialFaviconUrl(publisherWebsite)
      : componentPublisherImage(repositoryUrl);
    items.push({
      id, title: text(server.title, 160) || id, description: text(server.description, 320),
      website,
      repository: repositoryUrl,
      accountUrl: /hyperbrowser/i.test(id + " " + text(server.title, 160)) ? "https://app.hyperbrowser.ai/signup" : "",
      logo: registryLogo(server.icons, id) || knownBrandLogo(id.split("/")[0].split(".").reverse().join(".")) || publisherLogo, endpoints: [...endpoints],
    });
  }
  return { items, cursor: text(record(response.metadata).nextCursor, 600) };
}

/** Cursor cycles mean the catalog is incomplete, not a successful final page. */
export function registryPageAdvance(cursor: string, next: string, visited: readonly string[]): { cursor: string; repeated: boolean } {
  if (!next) return { cursor: "", repeated: false };
  return next === cursor || visited.includes(next)
    ? { cursor: "", repeated: true }
    : { cursor: next, repeated: false };
}

export function parseApiDirectory(value: unknown): { items: ApiListing[]; omitted: number } {
  const entries = record(value).entries;
  if (!Array.isArray(entries) || !entries.length) throw new Error("Invalid API directory");
  const items = new Map<string, ApiListing>();
  let omitted = 0;
  for (const entry of entries) {
    const row = record(entry);
    const id = text(row.id, 400).trim();
    const title = text(row.title, 240).trim();
    const category = text(row.category, 120).trim();
    const specification = publicUrl(row.specification);
    const logo = publicUrl(row.logo);
    if (!id || !title || !specification.startsWith("https://api.apis.guru/v2/specs/") || items.has(id)) {
      omitted++;
      continue;
    }
    items.set(id, { id, title, category, specification, logo: logo.startsWith("https://api.apis.guru/v2/cache/logo/") ? logo : "", description: text(row.description, 1000), version: text(row.version, 80) });
  }
  if (!items.size) throw new Error("API directory contains no readable specifications");
  return { items: [...items.values()], omitted };
}
