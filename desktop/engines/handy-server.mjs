import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBoundedAudioBody } from "./handy-http.mjs";

const root = process.env.ADRIAN_ENGINE_ROOT;
const cli = process.env.ADRIAN_TRANSCRIBE;
const ffmpeg = process.env.ADRIAN_FFMPEG;
const model = process.env.ADRIAN_WHISPER_MODEL;
const port = 4196;

function allowedOrigin(origin) {
  if (!origin) return "http://127.0.0.1:41731";
  try {
    const url = new URL(origin);
    const normalized = `${url.protocol}//${url.host}`.replace(/\/$/, "");
    if (configuredOrigins().has(normalized)) return origin;
  } catch {
    return "";
  }
  return "";
}

const HANDY_PROCESS_TIMEOUT_MS = 30_000;
const HANDY_MAX_STDERR_CHARS = 16_384;
const DEFAULT_ALLOWED_ORIGINS = new Set([
  "https://adrians-mind.vercel.app",
  "http://127.0.0.1:41731",
  "http://localhost:41731",
]);

function configuredOrigins() {
  const extra = (process.env.ADRIAN_HANDY_ORIGINS || "")
    .split(",")
    .map((value) => value.trim().replace(/\/$/, ""))
    .filter(Boolean);
  return new Set([...DEFAULT_ALLOWED_ORIGINS, ...extra]);
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, HANDY_PROCESS_TIMEOUT_MS);
    child.stderr.on("data", (chunk) => {
      if (stderr.length < HANDY_MAX_STDERR_CHARS) {
        stderr += String(chunk).slice(0, HANDY_MAX_STDERR_CHARS - stderr.length);
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error(`${command} timed out.`));
      else if (code === 0) resolve(stderr);
      else reject(new Error(stderr.trim() || `${command} exited ${code}`));
    });
  });
}

function jsonHeaders() {
  return {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
}

const server = createServer(async (request, response) => {
  const rawOrigin = request.headers.origin;
  const origin = allowedOrigin(rawOrigin);
  if (origin) response.setHeader("access-control-allow-origin", origin);
  response.setHeader("access-control-allow-methods", "POST, OPTIONS");
  response.setHeader("access-control-allow-headers", "content-type");
  response.setHeader("vary", "Origin");
  if (request.method === "OPTIONS") {
    response.writeHead(origin ? 204 : 403);
    response.end();
    return;
  }
  if (rawOrigin && !origin) {
    response.writeHead(403, jsonHeaders());
    response.end(JSON.stringify({ ok: false, google: false, error: "Forbidden cross-origin request." }));
    return;
  }
  if (request.method !== "POST" || request.url !== "/handy-stt") {
    response.writeHead(404, jsonHeaders());
    response.end(JSON.stringify({ ok: false, google: false, error: "Not the Handy Whisper route." }));
    return;
  }
  let audio;
  try {
    audio = await readBoundedAudioBody(request);
  } catch (error) {
    const tooLarge = error && typeof error === "object" && "statusCode" in error && error.statusCode === 413;
    response.writeHead(tooLarge ? 413 : 400, jsonHeaders());
    response.end(JSON.stringify({
      ok: false,
      text: "",
      google: false,
      speak: false,
      error: tooLarge ? "The recording is too large. Use an audio clip no larger than 4 MB." : "The recording request could not be read.",
    }));
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), "handy-"));
  const raw = join(dir, "capture.bin");
  const wav = join(dir, "capture.wav");
  const out = join(dir, "transcript.txt");
  try {
    if (!root || !cli || !ffmpeg || !model) throw new Error("Handy is not packed with this application.");
    if (audio.length < 32) throw new Error("The capture was empty.");
    await writeFile(raw, audio, { mode: 0o600, flag: "wx" });
    await run(ffmpeg, ["-nostdin", "-y", "-protocol_whitelist", "file", "-i", raw, "-ar", "16000", "-ac", "1", wav]);
    await run(cli, ["-m", model, "-l", "en", "-q", "--timestamps", "none", wav, "-o", out]);
    const text = (await readFile(out, "utf8")).replace(/\s+/g, " ").trim();
    response.writeHead(200, jsonHeaders());
    response.end(JSON.stringify({
      ok: Boolean(text),
      text,
      engine: "transcribe.cpp",
      model: "whisper-tiny.en",
      source: "https://github.com/handy-computer/transcribe.cpp",
      google: false,
      speak: false,
      error: text ? undefined : "Handy heard no words.",
    }));
  } catch (error) {
    response.writeHead(422, jsonHeaders());
    response.end(JSON.stringify({
      ok: false,
      text: "",
      google: false,
      speak: false,
      error: error instanceof Error ? error.message : "Whisper did not transcribe.",
    }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`handy whisper listening on ${port}`);
});
