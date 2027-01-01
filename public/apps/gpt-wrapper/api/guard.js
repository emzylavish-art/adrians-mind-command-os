const crypto = require("crypto");

const ALLOWED_BRIDGE_PATHS = new Set([
  "/health",
  "/dashboard-data",
  "/v1/models",
  "/v1/chat/completions",
  "/v1/completions",
  "/v1/responses",
]);

const PRIVATE_HOST_RE = /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|169\.254\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|\[?(?:::1|::ffff:127\..*|f[cd][0-9a-f]{2}:.*|fe[89ab][0-9a-f]:.*)\]?)$/i;

function timingSafeHexEqual(actualHex, expectedHex) {
  if (typeof actualHex !== "string" || typeof expectedHex !== "string") return false;
  const a = Buffer.from(actualHex.toLowerCase(), "utf8");
  const b = Buffer.from(expectedHex.trim().toLowerCase(), "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isAllowedUpstream(raw) {
  if (!raw || typeof raw !== "string") return false;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const host = parsed.hostname;
  if (!host || PRIVATE_HOST_RE.test(host)) return false;
  return true;
}

function isAllowedPath(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.startsWith("/")) return false;
  if (rawPath.startsWith("//") || rawPath.includes("..") || rawPath.includes("\\")) return false;
  if (/[\x00-\x1f\x7f]/.test(rawPath)) return false;
  const pathname = rawPath.split("?", 1)[0];
  return ALLOWED_BRIDGE_PATHS.has(pathname);
}

function sendJson(res, status, payload) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.status(status).send(JSON.stringify(payload));
}

module.exports = async function handler(req, res) {
  const expected = process.env.BRIDGE_API_KEY_SHA256 || "";
  const secret = process.env.BRIDGE_INTERNAL_SECRET || "";
  const upstream = (process.env.BRIDGE_UPSTREAM || "").replace(/\/$/, "");
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const hash = crypto.createHash("sha256").update(token).digest("hex");

  if (!expected || !timingSafeHexEqual(hash, expected)) {
    sendJson(res, 401, { detail: "Invalid API key." });
    return;
  }
  if (!isAllowedUpstream(upstream)) {
    sendJson(res, 503, { detail: "Bridge upstream is not configured for remote access." });
    return;
  }

  const rawPath = String(req.query?.path || "/dashboard-data");
  if (!isAllowedPath(rawPath)) {
    sendJson(res, 400, { detail: "Requested bridge path is not allowed." });
    return;
  }

  try {
    const response = await fetch(upstream + rawPath, {
      method: req.method,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: auth,
        "X-GPT-Bridge-Secret": secret,
        "Content-Type": "application/json",
      },
      body: req.method === "GET" || req.method === "HEAD" ? undefined : JSON.stringify(req.body || {}),
    });
    const text = await response.text();
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    try {
      const parsed = text ? JSON.parse(text) : {};
      res.status(response.status).send(JSON.stringify(parsed));
    } catch {
      sendJson(res, response.ok ? 502 : response.status, { detail: "Bridge returned a non-JSON response." });
    }
  } catch (error) {
    const isTimeout = error && (error.name === "TimeoutError" || error.name === "AbortError");
    sendJson(res, isTimeout ? 504 : 502, { detail: isTimeout ? "Bridge request timed out." : "Bridge could not be reached." });
  }
};
