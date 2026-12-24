/**
 * DNS resolve + pin for external HTTP MCP servers.
 * Refuse if ANY resolved address is private, reserved, documentation, loopback, link-local, ULA or metadata;
 * pin the TCP connection to a validated public IP so a later DNS answer cannot
 * swap in a private target (DNS rebinding).
 */
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";


/** Hostnames that must never be reached from a hosted browser/MCP client. */
export function isLocalHostname(host: string): boolean {
  const normalized = host.toLowerCase().replace(/\.$/, "");
  if (normalized.includes(":")) return false; // IPv6 literals are classified by isPrivateAddressLiteral.
  return normalized === "localhost"
    || normalized === "127.0.0.1"
    || normalized.endsWith(".localhost")
    || normalized.endsWith(".local")
    || normalized.endsWith(".internal")
    || normalized.endsWith(".test")
    || normalized.endsWith(".invalid")
    || normalized.endsWith(".home.arpa")
    || normalized.endsWith(".lan")
    || !normalized.includes(".");
}

/**
 * True for private, loopback, link-local, CGNAT, unspecified, multicast and
 * IPv4-mapped literals. Hostnames that are not IP literals return false.
 */
function ipv6Words(host: string): number[] | null {
  let source = host.toLowerCase();
  const dotted = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(source);
  if (dotted) {
    const octets = dotted[1].split(".").map(Number);
    if (octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    source = source.slice(0, dotted.index) + high + ":" + low;
  }
  const halves = source.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const parts = [...left, ...Array(missing).fill("0"), ...right];
  if (parts.length !== 8) return null;
  const words = parts.map(part => /^[0-9a-f]{1,4}$/.test(part) ? Number.parseInt(part, 16) : Number.NaN);
  return words.every(Number.isFinite) ? words : null;
}

export function isPrivateAddressLiteral(hostname: string): boolean {
  let host = hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b, c] = [Number(v4[1]), Number(v4[2]), Number(v4[3])];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
      (a === 198 && ((b >= 18 && b <= 19) || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (!host.includes(":")) return false;
  const nat64Dotted = /^64:ff9b::(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host)
    ?? /^64:ff9b:(?:0{1,4}:){4}(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host);
  if (nat64Dotted) {
    const octets = nat64Dotted[1]!.split(".").map(Number);
    if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) return true;
    return isPrivateAddressLiteral(octets.join("."));
  }
  if (host === "::" || host === "::1") return true;
  const mapped = /^::ffff:(.+)$/.exec(host);
  if (mapped) {
    const tail = mapped[1];
    if (tail.includes(".")) return isPrivateAddressLiteral(tail);
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hex) {
      const n = (parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16);
      return isPrivateAddressLiteral([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."));
    }
    return true;
  }
  const words = ipv6Words(host);
  if (!words) return true;
  // Unspecified (::) and loopback (::1) in any compressed or expanded form.
  if (words.slice(0, 7).every(word => word === 0) && (words[7] === 0 || words[7] === 1)) return true;
  // IPv4-mapped (::ffff:a.b.c.d / 0:0:0:0:0:ffff:xxxx:xxxx) and deprecated IPv4-compatible (::a.b.c.d).
  if (words.slice(0, 5).every(word => word === 0) && (words[5] === 0xffff || words[5] === 0)) {
    const embeddedIPv4 = [
      words[6] >> 8, words[6] & 0xff, words[7] >> 8, words[7] & 0xff,
    ].join(".");
    return isPrivateAddressLiteral(embeddedIPv4);
  }
  // NAT64 well-known prefix (64:ff9b::/96) and local-use (64:ff9b:1::/48).
  if (words[0] === 0x64 && words[1] === 0xff9b) {
    if (words[2] === 1) return true;
    if (words.slice(2, 6).every(word => word === 0)) {
      const embeddedIPv4 = [
        words[6] >> 8, words[6] & 0xff, words[7] >> 8, words[7] & 0xff,
      ].join(".");
      return isPrivateAddressLiteral(embeddedIPv4);
    }
  }
  // ULA (fc00::/7), link-local (fe80::/10), multicast (ff00::/8), discard (100::/64),
  // 6to4 (2002::/16), Teredo/BMW/ORCHID/documentation (2001:0::, 2001:2::, 2001:10::, 2001:20::, 2001:db8::).
  if ((words[0] & 0xfe00) === 0xfc00) return true;
  if ((words[0] & 0xffc0) === 0xfe80) return true;
  if ((words[0] & 0xff00) === 0xff00) return true;
  if (words[0] === 0x0100 && words.slice(1, 4).every(word => word === 0)) return true;
  if (words[0] === 0x2002) return true;
  if (words[0] === 0x2001 && [0x0, 0x2, 0x10, 0x20, 0x0db8].includes(words[1]!)) return true;
  return false;
}


export type DnsLookupFn = (hostname: string) => Promise<string[]>;

export async function defaultDnsLookup(hostname: string): Promise<string[]> {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((row) => row.address);
}

function stripBrackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

export function isIpLiteralHostname(hostname: string): boolean {
  const host = stripBrackets(hostname);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  if (host.includes(":")) return true;
  return false;
}

export type ResolvePinResult =
  | { ok: true; hostname: string; pinnedAddress: string; addresses: string[] }
  | { ok: false; error: string };

/**
 * Resolve hostname and require every answer to be a public address.
 * Mixed public+private (classic rebinding dual answer) is refused.
 */
export async function resolveAndPinMcpHostname(
  hostname: string,
  lookup: DnsLookupFn = defaultDnsLookup,
): Promise<ResolvePinResult> {
  const host = stripBrackets(hostname);
  if (!host) return { ok: false, error: "The MCP hostname is empty." };

  if (isIpLiteralHostname(hostname)) {
    if (isPrivateAddressLiteral(hostname)) {
      return { ok: false, error: "Private, link-local and internal IP addresses are refused." };
    }
    return { ok: true, hostname: host, pinnedAddress: host, addresses: [host] };
  }

  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    return { ok: false, error: "The MCP hostname could not be resolved." };
  }
  if (!addresses.length) {
    return { ok: false, error: "The MCP hostname could not be resolved." };
  }

  const safe: string[] = [];
  for (const address of addresses) {
    const normalized = stripBrackets(address).toLowerCase();
    if (isPrivateAddressLiteral(normalized) || isPrivateAddressLiteral(address)) {
      return {
        ok: false,
        error: "The MCP hostname resolved to a private, link-local, or internal address (DNS rebinding guard).",
      };
    }
    safe.push(normalized);
  }

  // Prefer IPv4 pin when dual-stack is all-public.
  const pinned = safe.find((addr) => !addr.includes(":")) ?? safe[0]!;
  return { ok: true, hostname: host, pinnedAddress: pinned, addresses: safe };
}

type FetchLikeResponse = {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text: () => Promise<string>;
  body?: { getReader: () => ReadableStreamDefaultReader<Uint8Array> } | null;
};

/**
 * Fetch-like POST that connects to `pinnedAddress` while presenting `hostname`
 * for TLS SNI / Host. A custom `lookup` on the socket always returns the pin,
 * so a second DNS answer cannot redirect the TCP connection.
 */
export function pinnedHttpFetch(
  url: URL,
  pinnedAddress: string,
  hostname: string,
  init: RequestInit & { signal?: AbortSignal; streamResponse?: boolean | "all" } = {},
): Promise<FetchLikeResponse> {
  const lib = url.protocol === "https:" ? https : http;
  const path = `${url.pathname}${url.search}`;
  const headers: Record<string, string> = { host: hostname };
  const incoming = init.headers;
  if (incoming && typeof incoming === "object") {
    if (incoming instanceof Headers) {
      incoming.forEach((value, key) => {
        if (key.toLowerCase() !== "host") headers[key] = value;
      });
    } else if (Array.isArray(incoming)) {
      for (const [key, value] of incoming) {
        if (key.toLowerCase() !== "host") headers[key] = value;
      }
    } else {
      for (const [key, value] of Object.entries(incoming)) {
        if (key.toLowerCase() !== "host" && typeof value === "string") headers[key] = value;
      }
    }
  }

  const family = pinnedAddress.includes(":") ? 6 : 4;
  const pinnedLookup: NonNullable<https.RequestOptions["lookup"]> = (_host, _opts, cb) => {
    // Always return the validated pin — never re-resolve.
    (cb as (err: Error | null, address: string, family: number) => void)(null, pinnedAddress, family);
  };

  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: pinnedAddress,
        servername: hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        method: (init.method as string) || "GET",
        path,
        headers,
        lookup: pinnedLookup,
      },
      (res) => {
        const headerGet = (name: string) => {
          const value = res.headers[name.toLowerCase()];
          if (Array.isArray(value)) return value[0] ?? null;
          return value ?? null;
        };
        if (init.streamResponse === "all" || (init.streamResponse && headerGet("content-type")?.includes("text/event-stream"))) {
          // Preserve the validated socket pin while allowing model answer deltas
          // to arrive before upstream completion. Existing MCP callers retain
          // their buffered transport unless they explicitly select this mode.
          const body = Readable.toWeb(res) as ReadableStream<Uint8Array>;
          const status = res.statusCode ?? 0;
          resolve({ ok: status >= 200 && status < 300, status, headers: { get: headerGet }, body, text: () => new Response(body).text() });
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          const status = res.statusCode ?? 0;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            headers: { get: headerGet },
            text: async () => buf.toString("utf8"),
            body: null,
          });
        });
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    if (init.signal) {
      if (init.signal.aborted) {
        req.destroy(new Error("aborted"));
        reject(new Error("aborted"));
        return;
      }
      init.signal.addEventListener(
        "abort",
        () => {
          req.destroy(new Error("aborted"));
        },
        { once: true },
      );
    }
    if (typeof init.body === "string" || Buffer.isBuffer(init.body)) {
      req.write(init.body);
    }
    req.end();
  });
}
