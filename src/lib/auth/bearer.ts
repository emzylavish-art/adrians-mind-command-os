/**
 * Strictly extract an RFC 6750 Bearer token from an Authorization header or Request.
 * Non-Bearer schemes (e.g. Basic) and blank tokens return undefined.
 */
export function parseBearerHeader(header: string | null | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  if (!token || /\s/.test(token)) return undefined;
  return token;
}

export function readBearerToken(request: Request): string | undefined {
  return parseBearerHeader(request.headers.get("authorization"));
}
