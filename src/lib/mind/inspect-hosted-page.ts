import { fetchPinnedUrl } from "./media/ssrf.ts";

export function pageTextFromHtml(html: string): { title: string; excerpt: string } {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180) ?? "";
  const excerpt = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
  return { title, excerpt };
}

export function pageInspectError(error: string): string {
  if (/private address|unsafe host|credentials/i.test(error)) return "That address is not allowed. No page was opened.";
  if (/redirect/i.test(error)) return "The page redirected. No page was opened.";
  return "The page did not open. Nothing was substituted.";
}

/** Read one public page without launching a local browser or following a redirect. */
export async function inspectHostedPage(
  url: string,
  fetchPage: typeof fetchPinnedUrl = fetchPinnedUrl,
): Promise<{ ok: true; title: string; excerpt: string; error: "" } | { ok: false; title: ""; excerpt: ""; error: string }> {
  if (!/^https:\/\/\S+$/i.test(url) || url.includes("@")) {
    return { ok: false, title: "", excerpt: "", error: "Only an https page without credentials can be opened. No page was opened." };
  }
  const fetched = await fetchPage(url, { maxBytes: 200_000, timeoutMs: 8_000 });
  if (!fetched.ok) return { ok: false, title: "", excerpt: "", error: pageInspectError(fetched.error) };
  const text = pageTextFromHtml(fetched.bytes.toString("utf8"));
  if (!text.title && !text.excerpt) return { ok: false, title: "", excerpt: "", error: "The page did not return readable text. Nothing was substituted." };
  return { ok: true, title: text.title, excerpt: text.excerpt, error: "" };
}
