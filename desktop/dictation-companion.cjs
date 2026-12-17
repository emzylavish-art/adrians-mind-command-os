const http = require("node:http");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const COMPANION_PORT = 4198;
const SHORTCUT = "CommandOrControl+Shift+Space";
const MAX_BODY_BYTES = 64 * 1024;

function escapeSendKeys(text) {
  return text.replace(/[+^%~(){}[\]]/g, (char) => `{${char}}`);
}

function psSingleQuote(value) {
  return `'${String(value).replace(/[\r\n\0]/g, " ").replace(/['\u2018\u2019\u201a\u201b]/g, "''")}'`;
}

function isLoopbackAddress(address) {
  return !address || address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function isCrossSiteBrowserRequest(headers) {
  if (headers?.origin) return true;
  const site = headers?.["sec-fetch-site"];
  return typeof site === "string" && site !== "" && site !== "none";
}

function decideInsert(input) {
  const text = String(input.text || "").trim();
  if (!text) return { inserted: false, kept: "", note: "No words were captured. Nothing was inserted." };
  if (input.platform === "win32" && input.typed) {
    return { inserted: true, kept: text, note: "Inserted at the Windows caret. Nothing was sent." };
  }
  return { inserted: false, kept: text, note: "The words were kept. Nothing was sent." };
}

async function typeAtCaret(text, platform = process.platform) {
  const safe = escapeSendKeys(text);
  if (platform !== "win32") return false;
  await execFileAsync("powershell.exe", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait(${psSingleQuote(safe)})`], { timeout: 8000, windowsHide: true });
  return true;
}

function startCompanion(deps) {
  let widget = null;
  let held = "";
  const electron = deps.electron;
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    const send = (status, body) => {
      response.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      response.end(JSON.stringify(body));
    };
    if (!isLoopbackAddress(request.socket.remoteAddress)) {
      send(403, { ok: false, error: "Only this computer can use dictation." });
      return;
    }
    if (isCrossSiteBrowserRequest(request.headers)) {
      send(403, { ok: false, error: "Cross-site browser requests are blocked." });
      return;
    }
    if (url.pathname === "/summon" && request.method === "POST") {
      show();
      send(200, { ok: true });
      return;
    }
    if (url.pathname === "/done" && request.method === "POST") {
      const chunks = [];
      let total = 0;
      for await (const chunk of request) {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          send(413, { ok: false, error: "Dictation payload is too large." });
          return;
        }
        chunks.push(chunk);
      }
      let body;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString() || "{}");
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not-object");
        body = parsed;
      } catch {
        send(400, { ok: false, error: "Invalid JSON body." });
        return;
      }
      const text = String(body.text || held || "").trim();
      let typed = false;
      try {
        if (text && process.platform === "win32") typed = await typeAtCaret(text);
      } catch {
        typed = false;
      }
      if (!typed && text) deps.clipboard.writeText(text);
      held = text;
      send(200, decideInsert({ text, platform: process.platform, typed }));
      return;
    }
    if (url.pathname === "/cancel" && request.method === "POST") {
      held = "";
      send(200, { ok: true, note: "Cancelled. The recording was discarded." });
      return;
    }
    if (url.pathname === "/exit" && request.method === "POST") {
      send(200, { ok: true });
      deps.onExit?.();
      return;
    }
    send(404, { ok: false });
  });
  server.listen(COMPANION_PORT, "127.0.0.1");

  function show() {
    if (widget && !widget.isDestroyed()) {
      widget.show();
      widget.focus();
      return;
    }
    widget = new electron.BrowserWindow({
      width: 320,
      height: 168,
      title: "Dictation",
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: false,
      resizable: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    widget.loadFile(deps.page);
    widget.on("closed", () => { widget = null; });
  }

  const shortcutOk = electron.globalShortcut.register(SHORTCUT, show);
  return {
    port: COMPANION_PORT,
    shortcut: shortcutOk ? SHORTCUT : "",
    show,
    close() {
      server.close();
      electron.globalShortcut.unregister(SHORTCUT);
      if (widget && !widget.isDestroyed()) widget.close();
    },
  };
}

module.exports = { COMPANION_PORT, SHORTCUT, escapeSendKeys, psSingleQuote, isLoopbackAddress, isCrossSiteBrowserRequest, decideInsert, startCompanion };
