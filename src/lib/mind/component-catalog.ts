/** Source-backed discovery records. A package is neither an installed app nor an executable tool. */
import { curatedConnectors, directoryMatches, publisherConnectors, type DirectoryModelName, type DirectoryOauthName } from "./connector-directory.ts";
export type ComponentSetup =
  | { kind: "oauth"; name: DirectoryOauthName }
  | { kind: "provider"; name: DirectoryModelName }
  | { kind: "remote"; name: string; endpoint: string };
export type ComponentRecord = { slug: string; title: string; category: string; logo: string; tree: string; sourceUrl: string; description?: string; setup?: ComponentSetup };
/** Only explicitly reviewed native integrations can be routed from a source package.
 * Never infer executable capability, authentication, or an endpoint from upstream package metadata.
 */
const oauthPackages: Record<string, DirectoryOauthName> = {
  github:"GitHub", notion:"Notion", gmail:"Gmail", google_drive:"Google Drive", google_calendar:"Google Calendar", youtube:"YouTube", vercel:"Vercel",
};
const modelPackages: Record<string, {name: DirectoryModelName; title: string}> = {
  openai:{name:"OpenAI",title:"OpenAI API"}, anthropic:{name:"Claude",title:"Claude"}, google_gemini:{name:"Gemini",title:"Gemini"}, openrouter:{name:"OpenRouter",title:"OpenRouter"}, xai:{name:"Grok",title:"Grok"},
};
const remotePackages: Record<string,string> = {supabase:"Supabase",cloudflare:"Cloudflare"};
export function componentNativeSetup(slug:string): {setup:ComponentSetup;description:string}|undefined {
  if(Object.hasOwn(oauthPackages,slug)){
    const name=oauthPackages[slug],service=curatedConnectors.find(row=>row.title===name);
    if(service)return {setup:{kind:"oauth",name},description:service.description};
  }
  if(Object.hasOwn(modelPackages,slug)){
    const {name,title}=modelPackages[slug],service=curatedConnectors.find(row=>row.title===title);
    if(service)return {setup:{kind:"provider",name},description:service.description};
  }
  if(Object.hasOwn(remotePackages,slug)){
    const name=remotePackages[slug],service=curatedConnectors.find(row=>row.title===name);
    if(service?.endpoint)return {setup:{kind:"remote",name,endpoint:service.endpoint},description:service.description};
  }
  return undefined;
}
const sourceRepo = "https://github.com/PipedreamHQ/pipedream";
const reviewed: Record<string, readonly [string,string,string]> = {
  "github": [
    "github",
    "Developer",
    "GitHub"
  ],
  "notion": [
    "notion",
    "Productivity",
    "Notion"
  ],
  "gmail": [
    "gmail",
    "Communication",
    "Gmail"
  ],
  "google_drive": [
    "drive",
    "Productivity",
    "Google Drive"
  ],
  "google_calendar": [
    "calendar",
    "Productivity",
    "Google Calendar"
  ],
  "google_docs": [
    "docs",
    "Productivity",
    "Google Docs"
  ],
  "youtube": [
    "youtube",
    "Creativity",
    "YouTube"
  ],
  "slack": [
    "slack",
    "Communication",
    "Slack"
  ],
  "openai": [
    "openai",
    "AI models",
    "OpenAI"
  ],
  "anthropic": [
    "claude",
    "AI models",
    "Anthropic Claude"
  ],
  "google_gemini": [
    "gemini",
    "AI models",
    "Google Gemini"
  ],
  "openrouter": [
    "openrouter",
    "AI models",
    "OpenRouter"
  ],
  "supabase": [
    "supabase",
    "Developer",
    "Supabase"
  ],
  "vercel": [
    "vercel",
    "Developer",
    "Vercel"
  ],
  "cloudflare": [
    "cloudflare",
    "Developer",
    "Cloudflare"
  ],
  "xai": [
    "grok",
    "AI models",
    "xAI"
  ]
};
Object.assign(reviewed, {"mastercard":["catalog/mastercard","Finance","MasterCard"],"apple":["catalog/apple","Technology","Apple"],"xero":["catalog/xero","Finance","Xero"],"vonage":["catalog/vonage","Communication","Vonage"],"ticketmaster":["catalog/ticketmaster","Entertainment","Ticketmaster"],"nasa":["catalog/nasa","Research","NASA"],"digitalocean":["catalog/digitalocean","Cloud infrastructure","DigitalOcean"],"airbyte":["catalog/airbyte","Data","Airbyte"],"telegram_bot_api":["catalog/telegram","Communication","Telegram"],"telegram":["catalog/telegram","Communication","Telegram"],"red_hat":["catalog/redhat","Developer","Red Hat"],"redhat":["catalog/redhat","Developer","Red Hat"]});
Object.assign(reviewed, {"dropbox":["catalog/dropbox","Productivity","Dropbox"],"hubspot":["catalog/hubspot","Marketing","HubSpot"],"stripe":["catalog/stripe","Finance","Stripe"],"shopify":["catalog/shopify","Commerce","Shopify"],"google_analytics":["catalog/googleanalytics","Analytics","Google Analytics"],"google_search_console":["catalog/googlesearchconsole","Analytics","Google Search Console"],"tailscale":["catalog/tailscale","Developer","Tailscale"],"elevenlabs":["catalog/elevenlabs","Creativity","ElevenLabs"],"zoom":["catalog/zoom","Communication","Zoom"]});
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export function parseComponentCatalog(input: unknown) {
  const raw = record(input);
  if (raw.source !== sourceRepo || typeof raw.commit !== "string" || !/^[a-f0-9]{40}$/.test(raw.commit) || typeof raw.tree !== "string" || !/^[a-f0-9]{40}$/.test(raw.tree) || !Array.isArray(raw.entries)) throw new Error("Invalid component catalogue");
  const entries = new Map<string,ComponentRecord>();
  for (const input of raw.entries) {
    const row = record(input);
    const slug = typeof row.slug === "string" ? row.slug : "";
    const tree = typeof row.tree === "string" ? row.tree : "";
    if (!/^[a-zA-Z0-9_.-]{1,100}$/.test(slug) || slug === "." || slug === ".." || !/^[a-f0-9]{40}$/.test(tree) || entries.has(slug)) throw new Error("Malformed or duplicate component");
    const mark = Object.hasOwn(reviewed,slug) ? reviewed[slug] : undefined;
    const native=componentNativeSetup(slug);
    const description=native?.description ?? (mark ? publisherConnectors.find(row=>row.title===mark[2])?.description : undefined);
    entries.set(slug,{slug, title: mark?.[2] || slug.replace(/^_/, "").replace(/[_-]+/g," "), category: mark?.[1] || "Uncategorized", logo: mark ? "/brand/logos/"+mark[0]+".svg" : "",tree,sourceUrl: sourceRepo+"/tree/"+raw.commit+"/components/"+encodeURIComponent(slug), ...(description?{description}:{}),...(native?{setup:native.setup}:{})});
  }
  if (!entries.size) throw new Error("Empty component catalogue");
  return {commit:raw.commit,tree:raw.tree,entries:[...entries.values()]};
}
export function filterComponents(rows: readonly ComponentRecord[], query: string, category: string, supportedOnly = false) {
  return rows.filter(row => (!supportedOnly || Boolean(row.setup)) && (!category || row.category === category) && directoryMatches(query,row.slug,row.title,row.category,row.description || ""));
}
/** Keep UI rendering bounded even when the indexed collection has 100,000 records. */
export function catalogPage<T>(rows: readonly T[], page: number, size = 12) {
  const perPage = Number.isFinite(size) ? Math.max(1, Math.min(24, Math.floor(size))) : 12;
  const pageCount = Math.max(1, Math.ceil(rows.length / perPage));
  const index = Number.isFinite(page) ? Math.min(pageCount - 1,Math.max(0,Math.floor(page))) : 0;
  return {page:index,pageCount,items:rows.slice(index*perPage,(index+1)*perPage),total:rows.length};
}
