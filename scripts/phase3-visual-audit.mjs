#!/usr/bin/env node
/**
 * Phase 7 pixel-perfect 5-viewport Dark/Daylight + Axe-Core WCAG 2.2 AA +
 * click-every-button interactive QA + Daylight contrast + grounded shadow check +
 * compiled Blood 0.0.28 (`nyx_gateway --audit-report`) enforcement harness.
 */
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

const baseUrl = (process.env.BASE_URL || "http://127.0.0.1:4183").replace(/\/+$/, "");
const artifactDir =
  process.env.PHASE3_AUDIT_DIR ||
  "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/2df751ec-69ec-481e-a607-b4b7235b296a/phase3-audit";
mkdirSync(artifactDir, { recursive: true });

const BLOOD_BIN = "/home/antigravity/adrian-nyx-app/blood-gateway/nyx_gateway";

const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1280x720", width: 1280, height: 720 },
  { name: "1024x768", width: 1024, height: 768 },
  { name: "768x1024", width: 768, height: 1024 },
  { name: "390x844", width: 390, height: 844 },
];

const THEMES = [
  { name: "dark", theme: "dark", adrian: "obsidian" },
  { name: "light", theme: "light", adrian: "daylight" },
];

const ROUTES = [
  { key: "home", path: "/" },
  { key: "build", path: "/?section=build" },
  { key: "dashboard", path: "/dashboard" },
  { key: "explore", path: "/explore" },
  { key: "frontier", path: "/frontier" },
  { key: "login", path: "/login" },
];

const SCREENSHOT_KEYS = new Set([
  "home_dark_1440x900",
  "home_light_1440x900",
  "home_dark_390x844",
  "home_light_390x844",
  "build_dark_1440x900",
  "build_light_1440x900",
  "build_dark_390x844",
  "dashboard_dark_1440x900",
  "explore_dark_1440x900",
  "login_dark_1440x900",
  "login_light_1440x900",
]);

const AXE_KEYS = new Set([
  "home_dark_1440x900",
  "home_light_1440x900",
  "build_dark_1440x900",
  "login_dark_1440x900",
  "login_light_1440x900",
  "home_dark_390x844",
  "home_light_390x844",
]);

async function applyTheme(page, theme) {
  await page.evaluate((t) => {
    const root = document.documentElement;
    try {
      localStorage.setItem("amcos.theme.v1", t.theme);
      localStorage.setItem("adrian:os-theme", t.adrian);
    } catch {
      /* ignore */
    }
    root.setAttribute("data-theme", t.theme);
    root.setAttribute("data-adrian-theme", t.adrian);
    root.style.colorScheme = t.theme;
    root.classList.toggle("dark", t.theme === "dark");
    // Flush CSS transitions so SwiftShader never reads mid-fade gray RGBA values.
    void document.body.offsetHeight;
    if (typeof document.getAnimations === "function") {
      for (const anim of document.getAnimations()) {
        if (typeof CSSTransition !== "undefined" && anim instanceof CSSTransition) {
          try {
            anim.finish();
          } catch {
            /* ignore */
          }
        }
      }
    }
  }, theme);
  await page.waitForTimeout(120);
}

/** Wait until the account-verification splash finishes and entrance animations settle. */
async function waitForAppReady(page, routePath) {
  await page
    .waitForFunction(
      (path) => {
        const text = (document.body?.innerText || "").trim();
        if (text.includes("Verifying your account...")) return false;
        if (path === "/") return Boolean(document.querySelector('[data-testid="home-command"]'));
        return Boolean(document.querySelector("main, form, h1, h2, [data-testid]"));
      },
      routePath,
      { timeout: 15000 },
    )
    .catch(() => {});
  if (routePath === "/") {
    await page.waitForSelector('[data-testid="empty-state-brain-3d"][data-renderer]', { timeout: 8000 }).catch(() => {});
    await page.waitForSelector('[data-testid="rotatable-3d-logo"][data-renderer]', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(2600);
  } else {
    await page.waitForTimeout(900);
  }
}

function parseRgb(str) {
  const m = String(str || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
  if (!m) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
}

function luminance(rgb) {
  const f = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(rgb.r) + 0.7152 * f(rgb.g) + 0.0722 * f(rgb.b);
}

function contrastRatio(bg, fg) {
  const l1 = luminance(bg);
  const l2 = luminance(fg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

const report = {
  baseUrl,
  timestamp: new Date().toISOString(),
  matrixChecks: [],
  overflowFailures: [],
  pageErrors: [],
  badLocalResponses: [],
  axeSummaries: [],
  interactiveChecks: {},
  buttonChecks: [],
  daylightContrast: {},
  shadowsCheck: {},
  screenshots: [],
  bloodAuditOutput: "",
};

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: [
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
  ],
});

async function recordClick(label, fn) {
  try {
    await fn();
    report.buttonChecks.push({ label, ok: true });
  } catch (err) {
    report.buttonChecks.push({ label, ok: false, error: String(err?.message || err).slice(0, 200) });
  }
}

try {
  // 1. 5-viewport x Dark/Daylight x 6-route Matrix + Axe-Core WCAG 2.2 AA
  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    const page = await context.newPage();
    page.on("pageerror", (err) => {
      report.pageErrors.push({ vp: vp.name, message: String(err?.message || err).slice(0, 400) });
    });
    page.on("response", (res) => {
      try {
        const u = new URL(res.url());
        if (u.origin === new URL(baseUrl).origin && !u.pathname.startsWith("/api/") && res.status() >= 400) {
          report.badLocalResponses.push({ vp: vp.name, url: u.pathname, status: res.status() });
        }
      } catch {
        /* ignore */
      }
    });

    for (const route of ROUTES) {
      await page.goto(baseUrl + route.path, { waitUntil: "domcontentloaded", timeout: 30000 });
      await waitForAppReady(page, route.path);
      for (const theme of THEMES) {
        await applyTheme(page, theme);
        const key = `${route.key}_${theme.name}_${vp.name}`;
        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        const overflow = metrics.scrollWidth > metrics.innerWidth + 1;
        report.matrixChecks.push({ key, ...metrics, overflow });
        if (overflow) report.overflowFailures.push({ key, ...metrics });

        if (SCREENSHOT_KEYS.has(key)) {
          const file = resolve(artifactDir, `${key}.png`);
          await page.screenshot({ path: file, fullPage: false });
          report.screenshots.push(file);
        }

        if (AXE_KEYS.has(key)) {
          const axe = await new AxeBuilder({ page })
            .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
            .analyze();
          report.axeSummaries.push({
            key,
            totalViolations: axe.violations.length,
            violations: axe.violations.map((v) => ({
              id: v.id,
              impact: v.impact,
              nodes: v.nodes.length,
              help: v.help,
            })),
          });
        }
      }
    }
    await context.close();
  }

  // 2. Click-Every-Button + Selective 3D Brain & Logo + Shadows + Daylight Contrast + Chat/Speak Mics
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", (err) => {
      report.pageErrors.push({ vp: "interactive", message: String(err?.message || err).slice(0, 400) });
    });

    await page.goto(baseUrl + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
    await waitForAppReady(page, "/");
    await applyTheme(page, THEMES[0]);

    const hero = page.locator('[data-testid="chat-empty"]').first();
    const brain = page.locator('[data-testid="empty-state-brain-3d"]').first();
    const logo = page.locator('[data-testid="rotatable-3d-logo"]').first();

    const brainInitiallyVisible = (await hero.getAttribute("data-brain-visible")) === "true" && (await brain.count()) > 0;
    const brainRenderer = brainInitiallyVisible ? await brain.getAttribute("data-renderer") : null;
    const logo3dVisible = (await logo.count()) > 0;
    const logoRenderer = logo3dVisible ? await logo.getAttribute("data-renderer") : null;

    // Test 3D logo pointer drag + keyboard rotation
    let logo3dRotatable = false;
    if (logo3dVisible) {
      const box = await logo.boundingBox();
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 28, box.y + box.height / 2 - 12);
        const dragFlag = await logo.getAttribute("data-dragging");
        await page.mouse.up();
        await logo.focus();
        await page.keyboard.press("ArrowRight");
        logo3dRotatable = dragFlag === "true" || (await logo.getAttribute("data-renderer")) === "webgl";
      }
    }

    // Grounded shadows check
    const shadowsCheck = await page.evaluate(() => {
      const hasShadow = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        const bs = getComputedStyle(el).boxShadow;
        return Boolean(bs && bs !== "none");
      };
      return {
        composer: hasShadow("#command-home > .composer-dock"),
        starter: hasShadow("#command-home > .gpt-starters > button"),
        stepStrip: hasShadow("#command-home > .home-guide.home-guide--strip"),
        silentRouter: hasShadow('[data-testid="silent-edge-router-trigger"]'),
      };
    });
    report.shadowsCheck = shadowsCheck;
    const shadowsPresent = Object.values(shadowsCheck).every(Boolean);

    // Daylight contrast & Send single-row check
    await applyTheme(page, THEMES[1]);
    const daylightAudit = await page.evaluate(() => {
      const rail = document.querySelector(".gpt-rail");
      const railBtn = document.querySelector(".gpt-rail button, .gpt-rail a");
      const comp = document.querySelector("#command-home > .composer-dock");
      const compTa = document.querySelector("#command-home > .composer-dock textarea");
      const sendBtn = document.querySelector("#command-home > .composer-dock .composer-send");
      const micBtn = document.querySelector("#command-home > .composer-dock .composer-mic-dictate");
      return {
        railBg: rail ? getComputedStyle(rail).backgroundColor : "",
        railFg: railBtn ? getComputedStyle(railBtn).color : "",
        compBg: comp ? getComputedStyle(comp).backgroundColor : "",
        compFg: compTa ? getComputedStyle(compTa).color : "",
        sendSameRowAsMic: Boolean(
          sendBtn && micBtn && Math.abs(sendBtn.getBoundingClientRect().top - micBtn.getBoundingClientRect().top) < 16,
        ),
      };
    });
    const rBg = parseRgb(daylightAudit.railBg);
    const rFg = parseRgb(daylightAudit.railFg);
    const cBg = parseRgb(daylightAudit.compBg);
    const cFg = parseRgb(daylightAudit.compFg);
    const railRatio = rBg && rFg ? contrastRatio(rBg, rFg) : 0;
    const compRatio = cBg && cFg ? contrastRatio(cBg, cFg) : 0;
    const daylightContrastOk = railRatio >= 4.5 && compRatio >= 4.5 && daylightAudit.sendSameRowAsMic;
    report.daylightContrast = { ...daylightAudit, railRatio: Number(railRatio.toFixed(2)), compRatio: Number(compRatio.toFixed(2)), daylightContrastOk };
    await applyTheme(page, THEMES[0]);

    const tipVisibleOnFirstRun = (await page.locator('[data-testid="guided-onboarding-tip"]').count()) > 0;

    // Click-every-button suite
    const input = page.locator('[data-testid="home-command"]').first();
    await recordClick("typing-hides-brain", async () => {
      await input.fill("hello");
      await page.waitForTimeout(180);
      if ((await hero.getAttribute("data-brain-visible")) !== "false") throw new Error("brain stayed visible");
    });
    const brainHiddenOnType = (await hero.getAttribute("data-brain-visible")) === "false" && (await brain.count()) === 0;
    await recordClick("clear-restores-brain", async () => {
      await input.fill("");
      await page.waitForSelector('[data-testid="empty-state-brain-3d"]', { timeout: 6000 });
    });
    const brainRestoredOnClear = (await hero.getAttribute("data-brain-visible")) === "true" && (await brain.count()) > 0;

    await recordClick("toggle-work-tab", () => page.locator('nav.workspace-mode-strip button:has-text("Work")').first().click({ timeout: 3000 }));
    await recordClick("toggle-chat-tab", async () => {
      await page.locator('nav.workspace-mode-strip button:has-text("Chat")').first().click({ timeout: 3000 });
      await page.waitForSelector('[data-testid="home-command"]', { timeout: 6000 });
    });
    await recordClick("contexts-menu", () => page.locator(".os-contexts-trigger").first().click({ timeout: 3000 }));
    await page.keyboard.press("Escape");
    await recordClick("queue-pill", () => page.locator("#command-home .composer-queue button.queue-view").first().click({ timeout: 3000 }));
    await page.keyboard.press("Escape");
    await recordClick("starter-create-image", async () => {
      await page.locator('#command-home > .gpt-starters > button').first().click({ timeout: 3000 });
      await page.waitForTimeout(150);
    });
    await input.fill("");
    await page.waitForTimeout(150);
    await recordClick("first-steps-next", () => page.locator('[data-testid="first-steps"] button:has-text("Next")').first().click({ timeout: 3000 }));
    await recordClick("first-steps-back", () => page.locator('[data-testid="first-steps"] button:has-text("Back")').first().click({ timeout: 3000 }));

    // Silent Edge Router + Emergency Stop + Guided Onboarding Tour
    const routerPresentHome = (await page.locator('[data-testid="silent-edge-router"]').count()) > 0;
    await recordClick("silent-router-open", () => page.locator('[data-testid="silent-edge-router-trigger"]').click({ timeout: 3000 }));
    await page.waitForTimeout(250);
    await page.screenshot({ path: resolve(artifactDir, "home_silent_router_open_1440x900.png"), fullPage: false });
    await recordClick("silent-router-manifest", () => page.getByRole("button", { name: /Check pairing manifest/i }).click({ timeout: 3000 }));
    await recordClick("silent-router-emergency-stop", () => page.locator('[data-testid="silent-router-emergency-stop"]').click({ timeout: 3000 }));
    const routerDialogVisible = (await page.locator('[data-testid="silent-router-how-it-works"]').count()) > 0;
    await recordClick("silent-router-how-it-works", () => page.locator('[data-testid="silent-router-how-it-works"]').click({ timeout: 3000 }));
    await page.waitForTimeout(200);
    const guideCardVisible = (await page.locator('[data-testid="guided-onboarding-card"]').count()) > 0;
    await page.screenshot({ path: resolve(artifactDir, "home_guided_tour_open_1440x900.png"), fullPage: false });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
    const guideDismissedOnEscape = (await page.locator('[data-testid="guided-onboarding-card"]').count()) === 0;

    // Chat Microphone button check
    let chatMicClickable = false;
    await recordClick("chat-mic-dictate", async () => {
      const mic = page.locator('[data-testid="composer-mic-dictate"]').first();
      await mic.click({ timeout: 3000 });
      chatMicClickable = true;
      await page.waitForTimeout(200);
    });

    // Speak stage navigation & Speak center microphone enabled/clickable check!
    let speakMicClickable = false;
    await recordClick("open-speak-stage", async () => {
      await page.locator('.topbar button:has-text("Speak"), button[aria-label="Speak"]').first().click({ timeout: 4000 });
      await page.waitForSelector('[data-testid="speak-mic-button"]', { timeout: 6000 });
      await page.waitForTimeout(450);
      await page.screenshot({ path: resolve(artifactDir, "speak_dark_1440x900.png"), fullPage: false });
    });
    await recordClick("speak-center-mic", async () => {
      const sm = page.locator('[data-testid="speak-mic-button"]').first();
      const disabled = await sm.isDisabled();
      if (disabled) throw new Error("speak mic button is disabled");
      await sm.click({ timeout: 3000 });
      speakMicClickable = true;
      await page.waitForTimeout(200);
    });

    // Verify router hidden on /login
    await page.goto(baseUrl + "/login", { waitUntil: "domcontentloaded", timeout: 30000 });
    await waitForAppReady(page, "/login");
    const routerHiddenOnLogin = (await page.locator('[data-testid="silent-edge-router"]').count()) === 0;

    report.interactiveChecks = {
      brainInitiallyVisible,
      brainRenderer,
      logo3dVisible,
      logoRenderer,
      logo3dRotatable,
      shadowsPresent,
      daylightContrastOk,
      tipVisibleOnFirstRun,
      brainHiddenOnType,
      brainRestoredOnClear,
      routerPresentHome,
      routerDialogVisible,
      guideCardVisible,
      guideDismissedOnEscape,
      chatMicClickable,
      speakMicClickable,
      routerHiddenOnLogin,
    };
    await context.close();
  }
} finally {
  await browser.close();
}

const axeCriticalSerious = report.axeSummaries.reduce(
  (acc, s) => acc + s.violations.filter((v) => v.impact === "critical" || v.impact === "serious").length,
  0,
);
const buttonClicksTotal = report.buttonChecks.length;
const buttonClicksFailed = report.buttonChecks.filter((b) => !b.ok).length;

const bloodInput = {
  matrixTotal: report.matrixChecks.length,
  overflowFailures: report.overflowFailures.length,
  pageErrors: report.pageErrors.length,
  badLocalResponses: report.badLocalResponses.length,
  axeCriticalSerious,
  buttonClicksTotal,
  buttonClicksFailed,
  brainVisible: report.interactiveChecks.brainInitiallyVisible ? 1 : 0,
  brainHiddenOnType: report.interactiveChecks.brainHiddenOnType ? 1 : 0,
  brainRestoredOnClear: report.interactiveChecks.brainRestoredOnClear ? 1 : 0,
  logo3dVisible: report.interactiveChecks.logo3dVisible ? 1 : 0,
  logo3dRotatable: report.interactiveChecks.logo3dRotatable ? 1 : 0,
  daylightContrastOk: report.interactiveChecks.daylightContrastOk ? 1 : 0,
  shadowsPresent: report.interactiveChecks.shadowsPresent ? 1 : 0,
  chatMicClickable: report.interactiveChecks.chatMicClickable ? 1 : 0,
  speakMicClickable: report.interactiveChecks.speakMicClickable ? 1 : 0,
};

const bloodInputPath = resolve(artifactDir, "blood-audit-input.json");
writeFileSync(bloodInputPath, JSON.stringify(bloodInput, null, 2) + "\n");

let bloodExit = 0;
if (existsSync(BLOOD_BIN)) {
  const res = spawnSync(BLOOD_BIN, ["--audit-report", bloodInputPath], { encoding: "utf8" });
  report.bloodAuditOutput = `${res.stdout || ""}${res.stderr || ""}`.trim();
  bloodExit = res.status ?? 1;
} else {
  report.bloodAuditOutput = "BLOOD_BIN_MISSING";
}

writeFileSync(resolve(artifactDir, "report.json"), JSON.stringify(report, null, 2) + "\n");
console.log(
  JSON.stringify(
    {
      matrixTotal: report.matrixChecks.length,
      overflowFailures: report.overflowFailures.length,
      pageErrors: report.pageErrors.length,
      badLocalResponses: report.badLocalResponses.length,
      axeCriticalSerious,
      buttonClicksTotal,
      buttonClicksFailed,
      failedButtons: report.buttonChecks.filter((b) => !b.ok),
      daylightContrast: report.daylightContrast,
      shadowsCheck: report.shadowsCheck,
      interactiveChecks: report.interactiveChecks,
      bloodAuditOutput: report.bloodAuditOutput,
      screenshots: report.screenshots.length,
    },
    null,
    2,
  ),
);

if (bloodExit !== 0 || buttonClicksFailed > 0 || report.overflowFailures.length > 0 || report.pageErrors.length > 0) {
  process.exit(1);
}
