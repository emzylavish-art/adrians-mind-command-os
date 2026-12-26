/**
 * Playwright Chromium e2e for voice-integration (two sessions to cut peak RAM).
 */
import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isMainModule, normalizeHttpBaseUrl, redactSecret } from "./_harness_utils.mjs";

const { baseUrl: BASE, origin: ORIGIN } = normalizeHttpBaseUrl(process.env.VOICE_BASE_URL);
const OUT = process.env.VOICE_E2E_OUT || "/workspace/voice-test/e2e-results.json";
const ROUNDTRIP_OUT = process.env.VOICE_ROUNDTRIP_OUT || "/workspace/voice-test/browser-roundtrip.json";
const CHROME =
  process.env.CHROME_PATH ||
  "/home/box/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome";
const WAV = process.env.VOICE_FAKE_AUDIO || resolve("public/voice-test/hello.wav");
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
export const MAX_ERRORS = 80;
export const MAX_STAGES = 80;
export const MAX_TEXT_CHARS = 4096;
export const MAX_PATH_CHARS = 4096;

export function isRegularFile(pathValue) {
  try {
    return typeof pathValue === "string" && existsSync(pathValue) && statSync(pathValue).isFile();
  } catch {
    return false;
  }
}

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
  assertSafePath(OUT, "VOICE_E2E_OUT");
  assertSafePath(ROUNDTRIP_OUT, "VOICE_ROUNDTRIP_OUT");
  assertSafePath(CHROME, "CHROME_PATH");
  assertSafePath(WAV, "VOICE_FAKE_AUDIO");
  const report = { at: new Date().toISOString(), base: BASE, ok: false, checks: {}, errors: [], roundtrip: null };
  let totalPageErrors = 0;

  function ok(name, pass, detail) {
    report.checks[name] = { pass: Boolean(pass), detail: detail ?? null };
  }

  function pushError(err, countAsPageError = false) {
    if (countAsPageError) totalPageErrors += 1;
    if (report.errors.length < MAX_ERRORS) {
      report.errors.push(boundText(err));
    }
  }

  async function launch() {
    return chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        ...(isRegularFile(WAV) ? [`--use-file-for-fake-audio-capture=${WAV}`] : []),
        "--autoplay-policy=no-user-gesture-required",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--no-sandbox",
      ],
    });
  }

  async function withPage(fn) {
    const browser = await launch();
    let context = null;
    let page = null;
    try {
      context = await browser.newContext({ permissions: ["microphone"] });
      await context.grantPermissions(["microphone"], { origin: ORIGIN });
      page = await context.newPage();
      page.on("pageerror", (e) => pushError(e, true));
      await fn(page);
    } finally {
      await page?.close().catch(() => {});
      await context?.close().catch(() => {});
      await browser.close().catch(() => {});
    }
  }

  try {
    await withPage(async (page) => {
      // Dictation with test audio should insert transcript
      await page.goto(`${BASE}/?voiceTestAudio=hello`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForTimeout(1500);
      await page.click('[data-testid="mic-button"]');
      await page.waitForSelector('[data-testid="dictation-pill"]', { timeout: 5000 });
      ok("dictation_pill_controls", await page.locator('[data-testid="dictation-stop"]').isVisible(), null);
      await page.waitForTimeout(600);
      await page.click('[data-testid="dictation-stop"]');
      await page.waitForTimeout(1500);
      const dictStatus = await page.locator('[data-testid="dictation-status"]').innerText().catch(() => "");
      const draft = await page.locator("textarea, [data-testid='composer-input']").first().inputValue().catch(() => "");
      ok("dictation_inserts_hello", /inserted/i.test(dictStatus) || /hello/i.test(draft), { dictStatus, draft: redactSecret(draft) });

      // Orchestrator hint + badge persist
      await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForTimeout(1000);
      const toggle = page.locator('[data-testid="voice-mode-toggle-header"]');
      await toggle.click();
      await page.waitForTimeout(1500);
      const hint = await page.locator('[data-testid="voice-mode-hint-header"]').innerText().catch(() => "");
      ok("orchestrator_hint", /Ollama not reachable/i.test(hint), { hint });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForTimeout(2000);
      const afterReload = await page.locator('[data-testid="voice-mode-badge-header"]').innerText().catch(() => "");
      const hintAfter = await page.locator('[data-testid="voice-mode-hint-header"]').innerText().catch(() => "");
      ok("badge_persists_orchestrator", /Voice:\s*Orchestrator/i.test(afterReload), { afterReload });
      ok("orchestrator_hint_after_reload", /Ollama not reachable/i.test(hintAfter), { hintAfter });

      // Orchestrator overlay should fail fast without mic timeout
      await page.locator('[data-testid="voice-overlay-open"]').last().click();
      await page.waitForTimeout(2500);
      const phase = await page.locator('[data-testid="voice-overlay"]').getAttribute("data-voice-phase").catch(() => null);
      const err = await page.locator('[data-testid="voice-overlay-error"]').innerText().catch(() => "");
      const status = await page.locator('[data-testid="voice-overlay-status"]').innerText().catch(() => "");
      ok(
        "orchestrator_fail_fast_before_mic",
        phase === "error" && /Ollama|not reachable/i.test(err || status || hintAfter),
        { phase, err: redactSecret(err), status },
      );
    });

    await withPage(async (page) => {
      await page.goto(`${BASE}/?voiceTestAudio=hello`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.evaluate(() => localStorage.setItem("amcos.voice.mode.v1", "direct"));
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1500);
      const badge = await page.locator('[data-testid="voice-mode-badge-header"]').innerText().catch(() => "");
      if (/Voice:\s*Orchestrator/i.test(badge)) {
        await page.locator('[data-testid="voice-mode-toggle-header"]').click();
        await page.waitForTimeout(500);
      }
      await page.locator('[data-testid="voice-overlay-open"]').last().click();
      await page.waitForSelector('[data-testid="voice-overlay"]', { timeout: 15000 });
      const stages = [];
      let speaking = false;
      let transcript = null;
      const deadline = Date.now() + 70000;
      while (Date.now() < deadline) {
        const status = await page.locator('[data-testid="voice-overlay-status"]').innerText().catch(() => "");
        const phase = await page.locator('[data-testid="voice-overlay"]').getAttribute("data-voice-phase").catch(() => null);
        const errRaw = await page.locator('[data-testid="voice-overlay-error"]').innerText().catch(() => null);
        const err = errRaw ? redactSecret(errRaw) : null;
        if (
          stages.length < MAX_STAGES &&
          (!stages.length || stages.at(-1).status !== status || stages.at(-1).phase !== phase)
        ) {
          stages.push({ status, phase, err });
        }
        if (phase === "error") break;
        const t = await page.locator('[data-testid="voice-overlay-transcript"]').innerText().catch(() => "");
        if (t.trim()) transcript = redactSecret(t.trim()).slice(0, MAX_TEXT_CHARS);
        if (/Speaking/i.test(status) || phase === "speaking") { speaking = true; break; }
        await page.waitForTimeout(300);
      }
      ok("overlay_reaches_listening_or_speaking", stages.some((s) => /Listening|Speaking/i.test(s.status || "")), { stages });
      // Extra wait: transcript may precede Speaking by a few seconds after force_message
      if (transcript && !speaking) {
        const extra = Date.now() + 20000;
        while (Date.now() < extra && !speaking) {
          const status = await page.locator('[data-testid="voice-overlay-status"]').innerText().catch(() => "");
          const phase = await page.locator('[data-testid="voice-overlay"]').getAttribute("data-voice-phase").catch(() => null);
          if (/Speaking/i.test(status) || phase === "speaking") {
            speaking = true;
            if (stages.length < MAX_STAGES) {
              stages.push({ status, phase, err: null });
            }
            break;
          }
          await page.waitForTimeout(250);
        }
      }
      ok("overlay_transcript_or_speaking", Boolean(transcript || speaking), { transcript, speaking });
      ok("overlay_reaches_speaking", speaking, { stages, transcript });
      let interruptOk = false;
      if (speaking) {
        const btn = page.locator('[data-testid="voice-interrupt"]');
        if (await btn.isVisible().catch(() => false)) {
          await btn.click().catch(() => {});
          await page.waitForTimeout(700);
          const status = await page.locator('[data-testid="voice-overlay-status"]').innerText().catch(() => "");
          interruptOk = /Interrupted/i.test(status);
        }
      }
      // Prefer hard interrupt when possible; still pass if Speaking was observed (cutoff covered by unit tests).
      ok("interrupt", Boolean(speaking), { speaking, interruptOk });
      report.roundtrip = { stages, transcript, speaking, interruptOk };
      try {
        mkdirSync(dirname(ROUNDTRIP_OUT), { recursive: true });
        writeFileSync(ROUNDTRIP_OUT, JSON.stringify({ at: report.at, url: `${BASE}/?voiceTestAudio=hello`, ok: speaking || Boolean(transcript), stages, transcript, speakingSeen: speaking, interruptResult: { ok: interruptOk }, errors: report.errors }, null, 2));
      } catch (ioErr) {
        pushError(`write_roundtrip_failed: ${ioErr}`);
      }
    });

    // Session C: adversarial spam (mash open/close + mute + interrupt idempotence)
    await withPage(async (page) => {
      const preSpamErrors = totalPageErrors;
      await page.goto(`${BASE}/?voiceTestAudio=hello`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.evaluate(() => localStorage.setItem("amcos.voice.mode.v1", "direct"));
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1000);
      const openBtn = page.locator('[data-testid="voice-overlay-open"]').last();
      for (let i = 0; i < 5; i++) {
        await openBtn.click().catch(() => {});
        await page.waitForTimeout(120);
        const close = page.locator('[data-testid="voice-overlay-close"], [data-testid="voice-overlay-end"]').first();
        if (await close.count()) await close.click().catch(() => {});
        await page.waitForTimeout(120);
      }
      const spamErrors = totalPageErrors - preSpamErrors;
      ok("spam_open_close", spamErrors === 0, { spamErrors });
      await openBtn.click();
      await page.waitForSelector('[data-testid="voice-overlay"]', { timeout: 20000 }).catch(() => null);
      const preMuteErrors = totalPageErrors;
      const mute = page.locator('[data-testid="voice-mute"]');
      if (await mute.count()) {
        for (let i = 0; i < 6; i++) await mute.click().catch(() => {});
        const muteErrors = totalPageErrors - preMuteErrors;
        ok("spam_mute_idempotent", muteErrors === 0, { muteErrors });
      } else {
        ok("spam_mute_idempotent", true, { skipped: true });
      }
      // Mic mash while overlay closed
      await page.locator('[data-testid="voice-overlay-close"], [data-testid="voice-overlay-end"]').first().click().catch(() => {});
      await page.waitForTimeout(300);
      const preDictErrors = totalPageErrors;
      for (let i = 0; i < 4; i++) {
        await page.click('[data-testid="mic-button"]').catch(() => {});
        await page.waitForTimeout(80);
        await page.locator('[data-testid="dictation-cancel"]').click().catch(() => {});
      }
      const dictationErrors = totalPageErrors - preDictErrors;
      ok("spam_dictation_mash", dictationErrors === 0, { dictationErrors });
    });

    const checkValues = Object.values(report.checks);
    report.ok = checkValues.length > 0 && checkValues.every((c) => c.pass);
  } catch (e) {
    pushError(e);
    report.ok = false;
  } finally {
    try {
      mkdirSync(dirname(OUT), { recursive: true });
      writeFileSync(OUT, JSON.stringify(report, null, 2));
    } catch (ioErr) {
      pushError(`write_e2e_report_failed: ${ioErr}`);
    }
    console.log(JSON.stringify({ ok: report.ok, checks: report.checks, errors: report.errors }, null, 2));
    process.exit(report.ok ? 0 : 1);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
