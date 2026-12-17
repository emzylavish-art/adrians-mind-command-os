import { createServer, type Server } from "node:http";
import { searchWithGrok } from "../../xai-search.ts";

const PORT = 58641;

let server: Server | null = null;

export function codingSearchUrl(): string {
  return `http://127.0.0.1:${PORT}/search`;
}

export async function ensureCodingSearchBridge(): Promise<{ ok: boolean; url: string; error?: string }> {
  const url = codingSearchUrl();
  if (server?.listening) return { ok: true, url };
  try {
    const existing = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(800) });
    if (existing.status === 200 || existing.status === 502) return { ok: true, url };
  } catch {
    // The bridge is not listening yet.
  }
  server = createServer((request, response) => {
    const sendJson = (status: number, body: unknown) => {
      response.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      response.end(JSON.stringify(body));
    };
    const remote = request.socket.remoteAddress;
    if (remote && remote !== "127.0.0.1" && remote !== "::1" && remote !== "::ffff:127.0.0.1") {
      sendJson(403, { search_results: [] });
      return;
    }
    const fetchSite = request.headers["sec-fetch-site"];
    if (request.headers.origin || (typeof fetchSite === "string" && fetchSite !== "" && fetchSite !== "none")) {
      sendJson(403, { search_results: [] });
      return;
    }
    if (request.method !== "POST" || request.url !== "/search") {
      sendJson(404, { search_results: [] });
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let oversized = false;
    request.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > 16_384) {
        oversized = true;
        request.destroy();
        if (!response.headersSent) sendJson(413, { search_results: [] });
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (oversized || response.headersSent) return;
      void (async () => {
        let query = "";
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { text_query?: unknown };
          query = typeof body.text_query === "string" ? body.text_query : "";
        } catch {
          query = "";
        }
        const result = await searchWithGrok(query);
        if (!result.ok) {
          sendJson(502, { search_results: [], error: result.error || "Search returned no sources." });
          return;
        }
        sendJson(200, {
          search_results: result.citations.slice(0, 5).map((item) => ({
            title: item.title,
            url: item.url,
            snippet: item.title,
            site_name: safeHost(item.url),
          })),
        });
      })().catch(() => {
        if (!response.headersSent) sendJson(502, { search_results: [] });
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server?.once("error", reject);
    server?.listen(PORT, "127.0.0.1", () => resolve());
  });
  return { ok: true, url };
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
