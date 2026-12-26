/**
 * Headless Chromium round-trip against the local voice-integration preview.
 * Uses fake media devices + ?voiceTestAudio=hello (dev-only pipeline).
 */
import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { isMainModule, normalizeHttpBaseUrl, redactSecret } from "./_harness_utils.mjs";

const { baseUrl: BASE, origin: ORIGIN } = normalizeHttpBaseUrl(process.env.VOICE_BASE_URL);
const TARGET_URL = `${BASE}/?voiceTestAudio=hello`;
const OUT = process.env.VOICE_ROUNDTRIP_OUT || "/workspace/voice-test/browser-roundtrip.json";
const CHROME =
  process.env.CHROME_PATH ||
  "/home/box/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome";
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
export const MAX_STAGES = 80;
export const MAX_ERRORS = 80;
export const MAX_CONSOLE = 200;
export const MAX_TEXT_CHARS = 4096;
export const MAX_PATH_CHARS = 4096;

export function assertSafePath(pathValue, label = "path") {
  if (typeof pathValue !== "string" || !pathValue.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  if (pathValue.length > MAX_PATH_CHARS) {
    throw new RangeError(`${label} length ${pathValue.length} exceeds cap ${MAX_PATH_CHARS}`);
  }
  if (CONTROL_CHAR_RE.test(pathValue)) {
    throw new TypeError(`${label} must not contain ASCII control characters`);
  }
  return pathValue;
}

export function boundText(s, max = MAX_TEXT_CHARS) {
  const cap = Number.isInteger(max) && max >= 0 ? Math.min(max, MAX_TEXT_CHARS) : MAX_TEXT_CHARS;
  return redactSecret(s).slice(0, cap);
}

export async function main() {
  assertSafePath(OUT, "VOICE_ROUNDTRIP_OUT");
  assertSafePath(CHROME, "CHROME_PATH");
  const report = {
    at: new Date().toISOString(),
    url: TARGET_URL,
    ok: false,
    stages: [],
    transcript: null,
    speakingSeen: false,
    interruptResult: null,
    errors: [],
    console: [],
    finalStatus: null,
    finalPhase: null,
  };

  function pushStage(label, extra = {}) {
    if (report.stages.length < MAX_STAGES) {
      report.stages.push({ t: Date.now(), label, ...extra });
    }
  }

  function pushError(msg) {
    const clean = boundText(msg);
    if (clean && !report.errors.includes(clean) && report.errors.length < MAX_ERRORS) {
      report.errors.push(clean);
    }
  }

  function pushConsole(type, text) {
    if (report.console.length < MAX_CONSOLE) {
      report.console.push({ type: boundText(type, 64), text: boundText(text) });
    }
  }

  let browser = null;
  let context = null;
  let page = null;
  try {
    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
        "--disable-web-security",
      ],
    });

    context = await browser.newContext({
      permissions: ["microphone"],
    });
    await context.grantPermissions(["microphone"], { origin: ORIGIN });
    page = await context.newPage();
    page.on("console", (msg) => {
      pushConsole(msg.type(), msg.text());
    });
    page.on("pageerror", (err) => {
      pushError(err);
    });

    pushStage("goto");
    await page.goto(TARGET_URL, { waitUntil: "networkidle", timeout: 60000 });
    await page.waitForSelector('[data-testid="voice-overlay-open"]', { timeout: 30000 });
    pushStage("open_overlay_click");
    await page.click('[data-testid="voice-overlay-open"]');
    await page.waitForSelector('[data-testid="voice-overlay"]', { timeout: 10000 });

    // Poll status until listening / error / timeout
    const deadline = Date.now() + 45000;
    let lastStatus = "";
    let failedEarly = false;
    while (Date.now() < deadline) {
      const status = await page.locator('[data-testid="voice-overlay-status"]').innerText().catch(() => "");
      const phase = await page.locator('[data-testid="voice-overlay"]').getAttribute("data-voice-phase").catch(() => null);
      const errRaw = await page.locator('[data-testid="voice-overlay-error"]').innerText().catch(() => null);
      const err = errRaw ? redactSecret(errRaw) : null;
      if (status && status !== lastStatus) {
        pushStage("status", { status, phase, err });
        lastStatus = status;
      }
      if (err && (phase === "error" || /Connection failed/i.test(status))) {
        pushError(err);
        report.finalStatus = status;
        report.finalPhase = phase;
        failedEarly = true;
        break;
      }
      if (err) pushError(err);
      if (/Listening/i.test(status)) {
        report.finalStatus = status;
        report.finalPhase = phase;
        break;
      }
      await page.waitForTimeout(250);
    }

    // Wait for transcript from test WAV (skip if overlay already failed)
    if (!failedEarly) {
      const transcriptDeadline = Date.now() + 30000;
      while (Date.now() < transcriptDeadline) {
        const t = await page.locator('[data-testid="voice-overlay-transcript"]').innerText().catch(() => "");
        if (t && t.trim()) {
          report.transcript = redactSecret(t.trim()).slice(0, MAX_TEXT_CHARS);
          pushStage("transcript", { text: report.transcript });
          break;
        }
        const status = await page.locator('[data-testid="voice-overlay-status"]').innerText().catch(() => "");
        if (/Speaking/i.test(status)) {
          report.speakingSeen = true;
          pushStage("speaking_before_transcript", { status });
          break;
        }
        await page.waitForTimeout(300);
      }

      // Wait for Speaking
      const speakDeadline = Date.now() + 25000;
      while (Date.now() < speakDeadline && !report.speakingSeen) {
        const status = await page.locator('[data-testid="voice-overlay-status"]').innerText().catch(() => "");
        if (/Speaking/i.test(status)) {
          report.speakingSeen = true;
          pushStage("speaking", { status });
          break;
        }
        await page.waitForTimeout(250);
      }
    }

    if (report.speakingSeen) {
      const interruptVisible = await page.locator('[data-testid="voice-interrupt"]').isVisible().catch(() => false);
      if (interruptVisible) {
        await page.click('[data-testid="voice-interrupt"]').catch(() => {});
        await page.waitForTimeout(500);
        const status = await page.locator('[data-testid="voice-overlay-status"]').innerText().catch(() => "");
        const phase = await page.locator('[data-testid="voice-overlay"]').getAttribute("data-voice-phase").catch(() => null);
        report.interruptResult = { status, phase };
        pushStage("interrupt", report.interruptResult);
      } else {
        report.interruptResult = { error: "voice-interrupt not visible" };
      }
    }

    report.finalStatus =
      report.finalStatus ||
      (await page.locator('[data-testid="voice-overlay-status"]').innerText().catch(() => null));
    report.finalPhase =
      report.finalPhase ||
      (await page.locator('[data-testid="voice-overlay"]').getAttribute("data-voice-phase").catch(() => null));

    report.ok = Boolean(
      !failedEarly &&
        report.stages.some((s) => /Listening/i.test(s.status || "")) &&
        (report.transcript || report.speakingSeen),
    );
  } catch (err) {
    pushError(err);
  } finally {
    await page?.close().catch(() => {});
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    try {
      mkdirSync(dirname(OUT), { recursive: true });
      writeFileSync(OUT, JSON.stringify(report, null, 2));
    } catch (ioErr) {
      pushError(`write_report_failed: ${ioErr}`);
    }
    console.log(JSON.stringify({ ok: report.ok, out: OUT, stages: report.stages.map((s) => s.label + (s.status ? `:${s.status}` : "")), transcript: report.transcript, speakingSeen: report.speakingSeen, interruptResult: report.interruptResult, errors: report.errors }, null, 2));
    process.exit(report.ok ? 0 : 1);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
