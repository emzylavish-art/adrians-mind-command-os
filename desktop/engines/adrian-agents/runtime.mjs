import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync, writeSync, closeSync, constants } from "node:fs";
import path from "node:path";

const SAFE_SEGMENT = /^[A-Za-z0-9._-]{1,120}$/;

function assertSafeSegment(value, label) {
  if (typeof value !== "string" || !SAFE_SEGMENT.test(value) || value === "." || value === ".." || value.includes("..")) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
}

function isSymlink(file) {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

function atomicWrite(file, content, mode = 0o600) {
  if (isSymlink(file)) throw new Error("Refusing to write through a symbolic link.");
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, content, { encoding: "utf8", mode, flag: "wx" });
    chmodSync(tmp, mode);
    renameSync(tmp, file);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* ignore cleanup */ }
    throw error;
  }
}

export const ROOT = "desktop/engines/adrian-agents";
export const REVIEW = "desktop/engines/local-model/review";
export const MIND_PORTS = new Set([8765, 8766, 9222, 9400]);

export function layout(root) {
  return {
    root,
    memory: path.join(root, "memory"),
    queue: path.join(root, "queue"),
    output: path.join(root, "output"),
    logs: path.join(root, "logs"),
    skills: path.join(root, "skills"),
    jobs: path.join(root, "jobs"),
    workspaces: path.join(root, "workspaces"),
    envFile: path.join(root, "adrian-agents.env"),
    brainFile: path.join(root, "brain.json"),
  };
}

export function ensureLayout(root) {
  const dirs = layout(root);
  for (const key of ["memory", "queue", "output", "logs", "skills", "jobs", "workspaces"]) mkdirSync(dirs[key], { recursive: true });
  return dirs;
}

const ALLOWED_COMMANDS = new Set(["echo", "dir"]);

export function setBrain(file, input) {
  if (input.key) return { refused: "The key stays in the env file." };
  if (!input.baseUrl || !input.model || !input.keyEnv) return { refused: "A brain needs a base URL, model, and env key name." };
  const body = { baseUrl: input.baseUrl, model: input.model, keyEnv: input.keyEnv };
  atomicWrite(file, `${JSON.stringify(body, null, 2)}\n`);
  return body;
}

export function loadSkills(dirs) {
  return readdirSync(dirs.skills).filter((name) => name.endsWith(".md") || name.endsWith("SKILL.md"));
}

export function paperclipTask(dirs, id, text) {
  const file = path.join(dirs.jobs, `${assertSafeSegment(id, "task id")}.json`);
  atomicWrite(file, `${JSON.stringify({ id, text, state: "queued" })}\n`);
  return file;
}

export function proposeSend(dirs, botId, channel, text) {
  const file = path.join(dirs.output, `${Date.now()}-${assertSafeSegment(botId, "bot id")}-approval.json`);
  atomicWrite(file, `${JSON.stringify({ botId, channel, text, send: false, reason: "approval-required" })}\n`);
  return { file, sent: false };
}

export function allowCommand(command) {
  const name = command.trim().split(/\s+/)[0];
  if (!ALLOWED_COMMANDS.has(name)) return { refused: "That command is not on the allowlist." };
  return { allowed: name };
}

export function backoffMs(attempt) {
  if (!Number.isInteger(attempt) || attempt < 1) return 1000;
  return Math.min(30000, 1000 * 2 ** (attempt - 1));
}

export function inboundMessage(dirs, botId, text) {
  const destructive = /\b(delete|rm\b|format|wipe)\b/i.test(text);
  const blockedInput = /\b(move\s+mouse|mouse\s+(click|move)|click\s+at|keyboard\s+input|type\s+into|press\s+keys?|read\s+screen|capture\s+screen|browser\s+pointer|windows\s+desktop)\b/i.test(text);
  const kind = destructive || blockedInput ? "refused" : "inbound";
  const detail = destructive
    ? "untrusted destructive instruction"
    : blockedInput
      ? "blocked desktop input/screen/browser instruction"
      : "message accepted for approval";
  const line = logLine(dirs, botId, kind, detail);
  if (line.refused) return line;
  if (destructive) return { refused: "Untrusted channel text cannot delete files.", logged: line.file };
  if (blockedInput) return { refused: "Mouse, keyboard, screen reading, and browser control stay refused until owner-approved on a paired companion.", logged: line.file };
  return proposeSend(dirs, botId, "inbound", "Draft only. Not sent.");
}

export function writeEnvFile(file, entries) {
  const lines = Object.entries(entries).map(([key, value]) => {
    const rawKey = String(key);
    const rawValue = String(value);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawKey)) throw new Error(`Invalid env key: ${rawKey}`);
    if (/[\r\n\0]/.test(rawValue)) throw new Error(`Invalid newline or null character in env value for ${rawKey}`);
    return `${rawKey}=${rawValue}`;
  });
  atomicWrite(file, `${lines.join("\n")}\n`, 0o600);
  return { path: file, mode: 0o600, keys: Object.keys(entries) };
}

export function logLine(dirs, botId, kind, text) {
  const day = new Date().toISOString().slice(0, 10);
  const file = path.join(dirs.logs, `${day}.log`);
  if (isSymlink(file)) return { refused: "Refusing to append log through a symbolic link." };
  const line = `${new Date().toISOString()} ${botId} ${kind} ${text.replace(/[\r\n]/g, " ")}`;
  if (/=/.test(text) && /key|token|secret/i.test(text)) return { refused: "Secrets are not written to logs." };
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(file, flags, 0o600);
  try {
    writeSync(fd, `${line}\n`, undefined, "utf8");
  } finally {
    closeSync(fd);
  }
  return { file, line };
}

export function remember(dirs, botId, channel, thread, text) {
  const file = path.join(dirs.memory, `${assertSafeSegment(botId, "bot id")}-${assertSafeSegment(channel, "channel")}-${assertSafeSegment(thread, "thread")}.json`);
  const prior = !isSymlink(file) && exists(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  prior.push({ at: new Date().toISOString(), text });
  atomicWrite(file, `${JSON.stringify(prior, null, 2)}\n`);
  return file;
}

export function wipeMemory(file) {
  rmSync(file, { force: true });
  return { wiped: file };
}

export function enqueue(dirs, botId, text) {
  const at = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(dirs.queue, `${at}-${assertSafeSegment(botId, "bot id")}.json`);
  atomicWrite(file, `${JSON.stringify({ at: new Date().toISOString(), botId, text })}\n`);
  return file;
}

export function pollQueue(dirs) {
  return readdirSync(dirs.queue).filter((name) => name.endsWith(".json")).sort();
}

export function finishJob(dirs, name, result) {
  const safeName = assertSafeSegment(name, "job name");
  const src = path.join(dirs.queue, safeName);
  if (isSymlink(src)) throw new Error("Refusing to read job through a symbolic link.");
  const job = JSON.parse(readFileSync(src, "utf8"));
  const out = path.join(dirs.output, safeName);
  atomicWrite(out, `${JSON.stringify({ ...job, result, finished: new Date().toISOString() }, null, 2)}\n`);
  rmSync(src);
  return out;
}

export function sandboxPath(dirs, botId, target) {
  const base = path.resolve(dirs.workspaces, botId);
  const full = path.resolve(base, target);
  if (full !== base && !full.startsWith(`${base}${path.sep}`)) return { refused: "Sandbox blocks that path." };
  return { allowed: full };
}

export function bindAdmin(explicit) {
  if (explicit === true) return { host: "0.0.0.0", refused: "Remote admin is not opened by this contract." };
  return { host: "127.0.0.1", remote: false };
}

export function health(dirs, started) {
  return {
    status: "ok",
    host: "127.0.0.1",
    uptimeMs: Date.now() - started,
    activeBots: readdirSync(dirs.workspaces).length,
    queueDepth: pollQueue(dirs).length,
    lastError: null,
  };
}

export function reviewProposal(botId, text) {
  const at = new Date().toISOString().replace(/[:.]/g, "-");
  return { folder: REVIEW, file: `${at}-adrian-agents-${botId}.md`, body: `# Adrian's Mind proposal\n\n- at: ${new Date().toISOString()}\n- bot: ${botId}\n\n${text}\n` };
}

export function restartNote(botId, reason) {
  return `${new Date().toISOString()} ${botId} restart ${reason}`;
}

export function portAllowed(port) {
  return Number.isInteger(port) && port >= 1024 && port <= 65535 && !MIND_PORTS.has(port);
}

function exists(file) {
  try {
    readFileSync(file);
    return true;
  } catch {
    return false;
  }
}
