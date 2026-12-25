import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_SAMPLE_RATE = 192_000;
export const MAX_PCM_BYTES = 28_800_000; // 10 min of 24 kHz PCM16 mono
const SECRET_ENVS = ["XAI_VOICE_API_KEY", "OPENAI_API_KEY", "XAI_MANAGEMENT_API_KEY"];

export function redactSecret(s) {
  let out = String(s ?? "");
  for (const envName of SECRET_ENVS) {
    const val = typeof process.env?.[envName] === "string" ? process.env[envName].trim() : "";
    if (val && out.includes(val)) {
      out = out.split(val).join("[REDACTED]");
    }
  }
  return out
    .replace(/xai-client-secret\.[^\s'",}\]]+/gi, "xai-client-secret.[REDACTED]")
    .replace(/Bearer\s+[^\s'",}\]]+/gi, "Bearer [REDACTED]")
    .replace(/\b(?:xai-(?!client-secret\.)|sk-)[A-Za-z0-9_-]{8,}/g, "[REDACTED]")
    .replace(/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/g, "[REDACTED]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED]");
}

export function parseEnvSecret(content, varName = "XAI_VOICE_API_KEY") {
  if (typeof varName !== "string" || !varName.trim()) {
    throw new TypeError("varName must be a non-empty string");
  }
  const key = varName.trim();
  const escaped = key.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^\\s*(?:export\\s+)?${escaped}\\s*=\\s*(.*)$`);
  for (const rawLine of String(content ?? "").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const m = rawLine.match(re);
    if (!m) continue;
    let val = m[1].trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1).trim();
    }
    if (val) return val;
  }
  return null;
}

export function loadVoiceKey({
  env = process.env,
  paths = ["/home/box/.secrets/xai_voice.env"],
  varName = "XAI_VOICE_API_KEY",
} = {}) {
  if (typeof varName !== "string" || !varName.trim()) {
    throw new TypeError("varName must be a non-empty string");
  }
  const key = varName.trim();
  const fromEnv = typeof env?.[key] === "string" ? env[key].trim() : "";
  if (fromEnv) return fromEnv;
  for (const p of paths) {
    if (typeof p === "string" && p.trim() && existsSync(p)) {
      const found = parseEnvSecret(readFileSync(p, "utf8"), key);
      if (found) return found;
    }
  }
  throw new Error(`${key} not set and missing from secrets files`);
}

export function pcm16ToWav(pcmBuf, sampleRate) {
  if (!(pcmBuf instanceof Uint8Array)) {
    throw new TypeError("pcmBuf must be a Buffer or Uint8Array");
  }
  if (pcmBuf.length % 2 !== 0) {
    throw new RangeError(`pcm16 byte length must be even, got ${pcmBuf.length}`);
  }
  if (pcmBuf.length > MAX_PCM_BYTES) {
    throw new RangeError(`pcm16 byte length ${pcmBuf.length} exceeds cap ${MAX_PCM_BYTES}`);
  }
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > MAX_SAMPLE_RATE) {
    throw new RangeError(`sampleRate must be an integer in 1..${MAX_SAMPLE_RATE}, got ${sampleRate}`);
  }
  const pcm = Buffer.isBuffer(pcmBuf) ? pcmBuf : Buffer.from(pcmBuf.buffer, pcmBuf.byteOffset, pcmBuf.byteLength);
  const dataSize = pcm.length;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  pcm.copy(buf, 44);
  return buf;
}

export function wavToPcm16(bufOrPath, defaultRate = 24000) {
  if (!Number.isInteger(defaultRate) || defaultRate <= 0 || defaultRate > MAX_SAMPLE_RATE) {
    throw new RangeError(`defaultRate must be an integer in 1..${MAX_SAMPLE_RATE}, got ${defaultRate}`);
  }
  let buf;
  if (typeof bufOrPath === "string") {
    if (!bufOrPath.trim()) {
      throw new RangeError("WAV path must be a non-empty string");
    }
    const st = statSync(bufOrPath);
    if (st.size > MAX_PCM_BYTES + 1024 * 1024) {
      throw new RangeError(`WAV file size ${st.size} exceeds cap`);
    }
    buf = readFileSync(bufOrPath);
  } else if (bufOrPath instanceof Uint8Array) {
    buf = Buffer.isBuffer(bufOrPath)
      ? bufOrPath
      : Buffer.from(bufOrPath.buffer, bufOrPath.byteOffset, bufOrPath.byteLength);
  } else {
    throw new TypeError("bufOrPath must be a file path string, Buffer, or Uint8Array");
  }
  if (buf.length < 12 || buf.toString("utf8", 0, 4) !== "RIFF" || buf.toString("utf8", 8, 12) !== "WAVE") {
    throw new Error(`Not a valid RIFF/WAVE file${typeof bufOrPath === "string" ? `: ${bufOrPath}` : ""}`);
  }
  let offset = 12;
  let dataOffset = -1;
  let dataSize = 0;
  let rate = defaultRate;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("utf8", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    offset += 8;
    if (id === "fmt ") {
      if (size < 16 || offset + 16 > buf.length) {
        throw new Error("WAV fmt chunk truncated");
      }
      const audioFormat = buf.readUInt16LE(offset);
      const numChannels = buf.readUInt16LE(offset + 2);
      rate = buf.readUInt32LE(offset + 4);
      const bitsPerSample = buf.readUInt16LE(offset + 14);
      if (audioFormat !== 1) {
        throw new Error(`WAV unsupported audio format: ${audioFormat} (expected PCM=1)`);
      }
      if (numChannels !== 1) {
        throw new Error(`WAV unsupported channel count: ${numChannels} (expected mono=1)`);
      }
      if (bitsPerSample !== 16) {
        throw new Error(`WAV unsupported bit depth: ${bitsPerSample} (expected 16)`);
      }
      if (!Number.isInteger(rate) || rate <= 0 || rate > MAX_SAMPLE_RATE) {
        throw new Error(`WAV invalid sample rate: ${rate}`);
      }
    } else if (id === "data") {
      dataOffset = offset;
      dataSize = Math.min(size, buf.length - offset);
      break;
    }
    const advance = size + (size % 2);
    if (advance <= 0 && size !== 0) break;
    offset += advance;
  }
  if (dataOffset < 0 || dataSize <= 0) {
    throw new Error("WAV missing non-empty data chunk");
  }
  if (dataSize > MAX_PCM_BYTES) {
    throw new RangeError(`WAV data size ${dataSize} exceeds cap ${MAX_PCM_BYTES}`);
  }
  if (dataSize % 2 !== 0) {
    throw new Error(`WAV PCM16 data chunk has odd byte length: ${dataSize}`);
  }
  return { pcm: buf.subarray(dataOffset, dataOffset + dataSize), rate };
}

export function chunkPcm(pcm, bytesPerChunk) {
  if (!(pcm instanceof Uint8Array)) {
    throw new TypeError("pcm must be a Buffer or Uint8Array");
  }
  if (!Number.isInteger(bytesPerChunk) || bytesPerChunk <= 0) {
    throw new RangeError(`bytesPerChunk must be a positive integer, got ${bytesPerChunk}`);
  }
  const buf = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const chunks = [];
  for (let i = 0; i < buf.length; i += bytesPerChunk) {
    chunks.push(buf.subarray(i, Math.min(buf.length, i + bytesPerChunk)));
  }
  return chunks;
}

export function chunkBase64(pcm, bytesPerChunk) {
  return chunkPcm(pcm, bytesPerChunk).map((c) => c.toString("base64"));
}

export function safeWsSend(ws, obj) {
  if (!ws || ws.readyState !== 1 || typeof ws.send !== "function") return false;
  const payload = JSON.stringify(obj);
  try {
    ws.send(payload);
    return true;
  } catch {
    return false;
  }
}

export function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return resolve(fileURLToPath(metaUrl)) === resolve(process.argv[1]);
  } catch {
    return false;
  }
}

export function normalizeHttpBaseUrl(rawUrl, fallback = "http://127.0.0.1:8091") {
  const candidate =
    typeof rawUrl === "string" && rawUrl.trim() ? rawUrl.trim() : fallback;
  if (typeof candidate !== "string" || !candidate.trim()) {
    throw new TypeError("baseUrl must be a non-empty HTTP(S) URL");
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new TypeError(`Invalid base URL: ${candidate}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new TypeError(`Base URL must use http: or https:, got ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new TypeError("Base URL must not include embedded credentials");
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return {
    baseUrl: `${parsed.origin}${cleanPath}`,
    origin: parsed.origin,
  };
}
