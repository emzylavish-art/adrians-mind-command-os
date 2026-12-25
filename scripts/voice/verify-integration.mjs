#!/usr/bin/env node
/**
 * Live voice-integration verification against xAI.
 * Loads XAI_VOICE_API_KEY from env or /home/box/.secrets/xai_voice.env.
 * Never prints key values. Writes /workspace/voice-test/integration-verify.json
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  chunkBase64,
  isMainModule,
  loadVoiceKey,
  redactSecret,
  safeWsSend,
} from './_harness_utils.mjs';

const require = createRequire(import.meta.url);
let _WebSocket;
function getWebSocket() {
  if (!_WebSocket) _WebSocket = require('ws');
  return _WebSocket;
}
const OUT = process.env.VOICE_TEST_DIR || '/workspace/voice-test';
const SAMPLE_RATE = 24000;

export async function mint(key) {
  const res = await fetch('https://api.x.ai/v1/realtime/client_secrets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ expires_after: { seconds: 180 } }),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, hasValue: Boolean(json.value), value: json.value ?? null, expires_at: json.expires_at ?? null };
}

export async function tts(key, text) {
  const res = await fetch('https://api.x.ai/v1/tts', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ text, voice_id: 'eve', language: 'en', output_format: { codec: 'wav', sample_rate: SAMPLE_RATE } }),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, bytes: buf.length, content_type: res.headers.get('content-type') };
}

export async function stt(key, wavPath) {
  const wav = readFileSync(wavPath);
  const form = new FormData();
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'prompt.wav');
  form.append('model', 'grok-voice-transcribe-2.0');
  const res = await fetch('https://api.x.ai/v1/stt', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(30_000),
    body: form,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, text: json.text || null, duration: json.duration ?? null };
}

export async function captureOnlyRoundtrip(secret, pcm) {
  if (!secret || typeof secret !== 'string') {
    return { skipped: true, reason: 'client_secret_missing', transcript: null, forceAudioBytes: 0, events: [] };
  }
  const events = [];
  let transcript = null;
  let forceAudioBytes = 0;
  await new Promise((resolve) => {
    let settled = false;
    let cancelled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      cancelled = true;
      clearTimeout(timer);
      resolve();
    };
    const ws = new (getWebSocket())('wss://api.x.ai/v1/realtime?model=grok-voice-latest', {
      headers: { Authorization: `Bearer ${secret}` },
    });
    const timer = setTimeout(() => { try { ws.close(); } catch { /* ignore */ } done(); }, 25000);
    const send = (o) => safeWsSend(ws, o);
    let forceSent = false;
    let streamStarted = false;
    ws.on('message', (data, isBinary) => {
      if (isBinary) { forceAudioBytes += Buffer.from(data).length; return; }
      let msg;
      try { msg = JSON.parse(String(data)); } catch { return; }
      events.push(msg.type);
      if (msg.type === 'session.created') {
        send({
          type: 'session.update',
          session: {
            voice: 'eve',
            instructions: 'Listen only. Do not answer unless force_message.',
            turn_detection: { type: 'server_vad' },
            audio: {
              input: { format: { type: 'audio/pcm', rate: SAMPLE_RATE } },
              output: { format: { type: 'audio/pcm', rate: SAMPLE_RATE } },
            },
          },
        });
      }
      if (msg.type === 'session.updated' && !streamStarted) {
        streamStarted = true;
        const silence = Buffer.alloc(SAMPLE_RATE * 2);
        (async () => {
          for (const part of [...chunkBase64(pcm, 4800), ...chunkBase64(silence, 4800)]) {
            if (cancelled || !send({ type: 'input_audio_buffer.append', audio: part })) return;
            await new Promise((r) => setTimeout(r, 95));
          }
          if (!cancelled) events.push('client.streamed');
        })();
      }
      if (msg.type === 'response.created' && !forceSent) {
        send({ type: 'response.cancel' });
        events.push('auto_cancelled');
      }
      if (msg.type === 'conversation.item.input_audio_transcription.completed') {
        transcript = (msg.transcript || '').trim();
        events.push('TX:' + transcript);
      }
      if (msg.type === 'response.done' && transcript && !forceSent) {
        forceSent = true;
        send({
          type: 'conversation.item.create',
          item: {
            type: 'force_message',
            role: 'assistant',
            interruptible: true,
            content: [{ type: 'output_text', text: 'Heard you.' }],
          },
        });
        events.push('force_sent');
      }
      if (msg.type === 'response.output_audio.delta' && msg.delta) {
        forceAudioBytes += Buffer.from(msg.delta, 'base64').length;
      }
      if (msg.type === 'response.done' && forceSent && events.filter((e) => e === 'response.done').length >= 2) {
        try { ws.close(); } catch { /* ignore */ }
        done();
      }
      if (msg.type === 'error') events.push('ERR:' + redactSecret(msg.error?.message || ''));
    });
    ws.on('close', () => { done(); });
    ws.on('error', (err) => {
      events.push('ws_error:' + redactSecret(err?.message || ''));
      done();
    });
  });
  return { transcript, forceAudioBytes, events: events.slice(0, 80) };
}

export async function main() {
  const key = loadVoiceKey();
  mkdirSync(OUT, { recursive: true });
  const report = { at: new Date().toISOString(), zone: 'Africa/Lagos (UTC+1)', checks: {} };
  report.checks.client_secret = await mint(key);
  const secret = report.checks.client_secret.value;
  delete report.checks.client_secret.value;
  report.checks.tts = await tts(key, 'Integration speaking check.');
  const wav = join(OUT, 'prompt.wav');
  const pcmPath = join(OUT, 'prompt.pcm');
  if (!existsSync(wav)) throw new Error('missing prompt.wav — run scripts/voice/roundtrip.mjs first');
  if (!existsSync(pcmPath)) throw new Error('missing prompt.pcm — run scripts/voice/roundtrip.mjs first');
  report.checks.stt_rest = await stt(key, wav);
  const pcm = readFileSync(pcmPath);
  report.checks.capture_only_then_force = await captureOnlyRoundtrip(secret, pcm);
  report.ok = Boolean(
    report.checks.client_secret.status === 200 &&
    report.checks.tts.status === 200 &&
    report.checks.tts.bytes > 1000 &&
    report.checks.stt_rest.status === 200 &&
    report.checks.stt_rest.text &&
    report.checks.capture_only_then_force.transcript &&
    report.checks.capture_only_then_force.forceAudioBytes > 1000,
  );
  writeFileSync(join(OUT, 'integration-verify.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 2);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: redactSecret(err?.message || err) }));
    process.exit(1);
  });
}
