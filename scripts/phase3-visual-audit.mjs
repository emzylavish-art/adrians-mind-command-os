#!/usr/bin/env node
/**
 * Phase 3 Playwright 5-Viewport Dark/Daylight + Axe-Core WCAG 2.2 AA Audit.
 * Runs against a local built preview server (BASE_URL, default http://127.0.0.1:4173).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";

const baseUrl = (process.env.BASE_URL || "http://127.0.0.1:4173").replace(/\/+$/, "");
const artifactDir = resolve(
  process.env.PHASE3_AUDIT_DIR ||
    "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/2df751ec-69ec-481e-a607-b4b7235b296a/phase3-audit",
);
mkdirSync(artifactDir, { recursive: true });

const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900, isMobile: false },
  { name: "1280x720", width: 1280, height: 720, isMobile: false },
  { name: "1024x768", width: 1024, height: 768, isMobile: false },
  { name: "768x1024", width: 768, height: 1024, isMobile: true },
  { name: "390x844", width: 390, height: 844, isMobile: true },
];

const THEMES = [
  { name: "dark", dataTheme: "dark", adrianTheme: "obsidian" },
  { name: "light", dataTheme: "light", adrianTheme: "daylight" },
];

const ROUTES = [
  { key: "home", path: "/" },
  { key: "build", path: "/?section=build" },
  { key: "speak", path: "/?section=speak" },
  { key: "dashboard", path: "/dashboard" },
  { key: "explore", path: "/explore" },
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
  "speak_dark_1440x900",
  "dashboard_dark_1440x900",
  "explore_dark_1440x900",
  "login_dark_1440x900",
  "login_light_1440x900",
]);

const AXE_KEYS = new Set([
  "home_dark_1440x900",
  "home_light_1440x900",
  "home_dark_390x844",
  "home_light_390x844",
  "build_dark_1440x900",
  "login_dark_1440x900",
  "login_light_1440x900",
]);

async function applyTheme(page, theme) {
  await page.evaluate(({ dataTheme, adrianTheme }) => {
    document.documentElement.setAttribute("data-theme", dataTheme);
    document.documentElement.setAttribute("data-adrian-theme", adrianTheme);
    try {
      localStorage.setItem("mind-theme", dataTheme);
      localStorage.setItem("amcos.os-theme.v1", adrianTheme);
    } catch {
      /* ignore */
    }
  }, theme);
  await page.waitForTimeout(180);
}

const report = {
  baseUrl,
  startedAt: new Date().toISOString(),
  matrixChecks: [],
  overflowFailures: [],
  pageErrors: [],
  badLocalResponses: [],
  interactiveChecks: {},
  axeSummaries: [],
  screenshots: [],
};

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
  ],
});

try {
  // 1. 5-viewport x 2-theme x 6-route matrix sweep
  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      isMobile: vp.isMobile,
      hasTouch: vp.isMobile,
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => {
      report.pageErrors.push({ vp: vp.name, message: String(err?.message || err).slice(0, 400) });
    });
    page.on("response", (res) => {
      try {
        const url = new URL(res.url());
        const base = new URL(baseUrl);
        if (url.origin === base.origin && res.status() >= 400) {
          // /api/mind/* may honestly return 401 in unauthenticated Guest preview; track static assets/pages.
          if (!url.pathname.startsWith("/api/")) {
            report.badLocalResponses.push({ vp: vp.name, url: res.url(), status: res.status() });
          }
        }
      } catch {
        /* ignore */
      }
    });

    for (const route of ROUTES) {
      await page.goto(baseUrl + route.path, { waitUntil: "domcontentloaded", timeout: 30000 });
      await page
        .waitForSelector(route.path === "/" ? '[data-testid="home-command"]' : "main, h1, form", { timeout: 20000 })
        .catch(() => {});
      if (route.path === "/") {
        await page.waitForSelector('[data-testid="empty-state-brain-3d"][data-renderer]', { timeout: 8000 }).catch(() => {});
      }
      await page.waitForTimeout(700);
      for (const theme of THEMES) {
        await applyTheme(page, theme);
        const key = `${route.key}_${theme.name}_${vp.name}`;
        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          bodyScrollWidth: document.body ? document.body.scrollWidth : 0,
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
              sampleTargets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")),
            })),
          });
        }
      }
    }
    await context.close();
  }

  // 2. Interactive Phase 3 flow verification on Desktop Dark
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", (err) => {
      report.pageErrors.push({ vp: "interactive", message: String(err?.message || err).slice(0, 400) });
    });

    await page.goto(baseUrl + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForSelector('[data-testid="home-command"]', { timeout: 20000 }).catch(() => {});
    await page.waitForSelector('[data-testid="empty-state-brain-3d"][data-renderer]', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(1000);
    await applyTheme(page, THEMES[0]);

    const hero = page.locator('[data-testid="chat-empty"]').first();
    const brain = page.locator('[data-testid="empty-state-brain-3d"]').first();
    const brainInitiallyVisible = (await hero.getAttribute("data-brain-visible")) === "true" && (await brain.count()) > 0;
    const renderer = brainInitiallyVisible ? await brain.getAttribute("data-renderer") : null;

    const tipVisibleOnFirstRun = (await page.locator('[data-testid="guided-onboarding-tip"]').count()) > 0;

    // Check typing hides the 3D brain immediately and clearing restores it.
    const input = page.locator('[data-testid="home-command"]').first();
    await input.fill("hello");
    await page.waitForTimeout(200);
    const brainHiddenOnType = (await hero.getAttribute("data-brain-visible")) === "false" && (await brain.count()) === 0;
    await input.fill("");
    await page.waitForSelector('[data-testid="empty-state-brain-3d"]', { timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(200);
    const brainRestoredOnClear = (await hero.getAttribute("data-brain-visible")) === "true" && (await brain.count()) > 0;

    // Check silent edge router opens popover and launches Guided Onboarding.
    const router = page.locator('[data-testid="silent-edge-router"]');
    const routerPresentHome = (await router.count()) > 0;
    await page.locator('[data-testid="silent-edge-router-trigger"]').click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: resolve(artifactDir, "home_silent_router_open_1440x900.png"), fullPage: false });
    const routerDialogVisible = (await page.locator('[data-testid="silent-router-how-it-works"]').count()) > 0;

    await page.locator('[data-testid="silent-router-how-it-works"]').click();
    await page.waitForTimeout(250);
    await page.screenshot({ path: resolve(artifactDir, "home_guided_tour_open_1440x900.png"), fullPage: false });
    const guideCardVisible = (await page.locator('[data-testid="guided-onboarding-card"]').count()) > 0;

    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    const guideDismissedOnEscape = (await page.locator('[data-testid="guided-onboarding-card"]').count()) === 0;

    // Check silent edge router hidden on /login
    await page.goto(baseUrl + "/login", { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(400);
    const routerHiddenOnLogin = (await page.locator('[data-testid="silent-edge-router"]').count()) === 0;

    report.interactiveChecks = {
      brainInitiallyVisible,
      renderer,
      tipVisibleOnFirstRun,
      brainHiddenOnType,
      brainRestoredOnClear,
      routerPresentHome,
      routerDialogVisible,
      guideCardVisible,
      guideDismissedOnEscape,
      routerHiddenOnLogin,
    };
    await context.close();
  }
} finally {
  await browser.close();
}

report.finishedAt = new Date().toISOString();
writeFileSync(resolve(artifactDir, "report.json"), JSON.stringify(report, null, 2));

console.log(JSON.stringify({
  matrixTotal: report.matrixChecks.length,
  overflowFailures: report.overflowFailures.length,
  overflowDetail: report.overflowFailures.slice(0, 10),
  pageErrors: report.pageErrors.length,
  pageErrorDetail: report.pageErrors.slice(0, 5),
  badLocalResponses: report.badLocalResponses.length,
  badLocalDetail: report.badLocalResponses.slice(0, 5),
  interactiveChecks: report.interactiveChecks,
  axe: report.axeSummaries.map((a) => ({ key: a.key, total: a.totalViolations, criticalOrSerious: a.violations.filter((v) => v.impact === "critical" || v.impact === "serious") })),
  screenshots: report.screenshots.length,
}, null, 2));

const ic = report.interactiveChecks;
const allInteractiveOk =
  ic.brainInitiallyVisible &&
  ic.brainHiddenOnType &&
  ic.brainRestoredOnClear &&
  ic.routerPresentHome &&
  ic.routerDialogVisible &&
  ic.guideCardVisible &&
  ic.guideDismissedOnEscape &&
  ic.routerHiddenOnLogin;

if (report.pageErrors.length > 0 || report.badLocalResponses.length > 0 || !allInteractiveOk) {
  process.exitCode = 1;
}
