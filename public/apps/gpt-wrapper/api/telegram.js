const crypto = require("crypto");

function timingSafeHexEqual(actualHex, expectedHex) {
  if (typeof actualHex !== "string" || typeof expectedHex !== "string") return false;
  const a = Buffer.from(actualHex.toLowerCase(), "utf8");
  const b = Buffer.from(expectedHex.trim().toLowerCase(), "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res, status, payload) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.status(status).send(JSON.stringify(payload));
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    sendJson(res, 405, { ok: false, detail: "GET only." });
    return;
  }

  const expected = process.env.BRIDGE_API_KEY_SHA256 || "";
  if (!expected) {
    sendJson(res, 503, { ok: false, detail: "Bridge authentication is not configured." });
    return;
  }
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  if (!timingSafeHexEqual(hash, expected)) {
    sendJson(res, 401, { ok: false, detail: "Unauthorized." });
    return;
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN || "";
  if (!botToken) {
    sendJson(res, 503, { ok: false, detail: "Telegram bot is not configured." });
    return;
  }

  try {
    const response = await fetch("https://api.telegram.org/bot" + botToken + "/getMe", {
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    const me = await response.json().catch(() => null);
    if (!response.ok || !me || !me.ok || !me.result || typeof me.result.username !== "string") {
      sendJson(res, 502, { ok: false, detail: "Telegram verification failed." });
      return;
    }
    const username = me.result.username;
    sendJson(res, 200, {
      ok: true,
      username,
      start_url: "https://t.me/" + encodeURIComponent(username) + "?start=gptbridge",
    });
  } catch (error) {
    const isTimeout = error && (error.name === "TimeoutError" || error.name === "AbortError");
    sendJson(res, isTimeout ? 504 : 502, { ok: false, detail: isTimeout ? "Telegram request timed out." : "Telegram could not be reached." });
  }
};
