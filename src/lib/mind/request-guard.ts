export function decideFetchSite(input: {
  site: string | null;
  mode: string | null;
  dest: string | null;
  method: string;
}): "allow" | "block" {
  if (!input.site || input.site === "same-origin" || input.site === "none") return "allow";
  const topLevelGet =
    input.mode === "navigate" &&
    input.method === "GET" &&
    input.dest !== "object" &&
    input.dest !== "embed";
  return topLevelGet ? "allow" : "block";
}

/**
 * Same decision as the server guard, plus a same-origin POST whose Origin
 * matches the request URL. Does not read x-forwarded-host.
 */
export function decideRequestIsolation(request: {
  method: string;
  url: string;
  headers: { get(name: string): string | null };
}): "allow" | "block" {
  const site = request.headers.get("sec-fetch-site")?.trim().toLowerCase() || null;
  const origin = request.headers.get("origin")?.trim() || null;
  const isOriginSame = (() => {
    if (!origin) return null;
    if (origin === "null") return false;
    try {
      return new URL(origin).origin === new URL(request.url).origin;
    } catch {
      return false;
    }
  })();
  // Always reject an explicit cross-origin or opaque Origin header (even when Sec-Fetch-Site is absent).
  if (isOriginSame === false) return "block";
  const bySite = decideFetchSite({
    site,
    mode: request.headers.get("sec-fetch-mode"),
    dest: request.headers.get("sec-fetch-dest"),
    method: request.method,
  });
  if (bySite === "allow") return "allow";
  return isOriginSame === true ? "allow" : "block";
}
