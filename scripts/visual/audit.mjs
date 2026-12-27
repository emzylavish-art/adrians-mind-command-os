#!/usr/bin/env node
/**
 * Safe visual regression and accessibility audit.
 *
 * The navigation sweep only opens pages. Optional functional fixtures run in
 * fresh local contexts whose API/RPC traffic is intercepted and external traffic blocked.
 * Neither mode starts OAuth, invokes live tools/providers or writes account data.
 * Start the app separately, then run:
 *   BASE_URL=http://127.0.0.1:8080 npm run visual:audit
 */
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { evaluateVisualReport } from "./policy.mjs";
import { VISUAL_DESTINATIONS, verifyDestination } from "./destinations.mjs";
import { fixtureRequestDecision, installVisualFixture, VISUAL_FIXTURES } from "./fixture-states.mjs";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { isolateWorkspace } from "./isolate-workspace.mjs";

const baseUrl = process.env.BASE_URL ?? "http://127.0.0.1:8080/";
const readOnlyAudit = process.env.VISUAL_READ_ONLY === "1";
const targetCommit = process.env.VISUAL_TARGET_COMMIT || null;
const artifactDir = resolve(process.env.VISUAL_ARTIFACT_DIR ?? "artifacts/visual-audit");
const mode = process.env.VISUAL_AUDIT_MODE || "report";
if (!["report", "release"].includes(mode)) throw new Error("VISUAL_AUDIT_MODE must be report or release.");
const policy = JSON.parse(readFileSync(resolve(process.env.VISUAL_POLICY || "docs/verification/visual-policy.json"), "utf8"));
const baseline = process.env.VISUAL_BASELINE ? JSON.parse(readFileSync(resolve(process.env.VISUAL_BASELINE), "utf8")) : null;
const fixtureOnly = process.argv.includes("--fixture-only") || process.env.VISUAL_FIXTURE_ONLY === "1";
const requestedFixtures = (process.env.VISUAL_FIXTURE_STATES || (fixtureOnly ? Object.keys(VISUAL_FIXTURES).join(",") : "")).split(",").map((value) => value.trim()).filter(Boolean);
if (requestedFixtures.some((name) => !VISUAL_FIXTURES[name])) throw new Error("Unknown visual fixture state.");
if (requestedFixtures.length) fixtureRequestDecision(baseUrl, baseUrl, "GET");
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const dirty = Boolean(execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim());
const allViewports = [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "mobile", width: 390, height: 844, isMobile: true },
  { name: "narrow-mobile", width: 320, height: 720, isMobile: true },
];
const requestedViewports = (process.env.VISUAL_VIEWPORTS || "").split(",").map((value) => value.trim()).filter(Boolean);
if (requestedViewports.some((name) => !allViewports.some((viewport) => viewport.name === name))) {
  throw new Error("VISUAL_VIEWPORTS contains an unknown viewport.");
}
const viewports = requestedViewports.length
  ? allViewports.filter((viewport) => requestedViewports.includes(viewport.name))
  : allViewports;
const themes = ["dark", "light"];

// These are navigation-only controls. Do not add controls with side effects.
const primaryViews = VISUAL_DESTINATIONS.filter((item) => !item.more && !item.special && !["Chat home", "Chat fixture", "Settings"].includes(item.label)).map((item) => item.label);
const moreViews = VISUAL_DESTINATIONS.filter((item) => item.more).map((item) => item.label);
const PUBLIC_ROUTES = [
  { label: "Public Dashboard route", path: "/dashboard", heading: "Command Nexus" },
  { label: "Explore route", path: "/explore", heading: "Explore" },
  { label: "Research route", path: "/research", heading: "Research Desk" },
  { label: "Social route alias", path: "/social", ready: '[data-testid="adrian-social-workspace"]' },
  { label: "Memory route", path: "/memory", ready: "main" },
  { label: "GPT wrapper route", path: "/gpt-wrapper", heading: "GPT wrapper" },
  { label: "Login route", path: "/login", heading: "Sign in" },
  { label: "Unauthorized route", path: "/unauthorized", heading: "Not signed in" },
  { label: "Personas route alias", path: "/personas", heading: "Explore" },
];



mkdirSync(artifactDir, { recursive: true });

function slug(value) {
  return value.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replaceAll(/(^-|-$)/g, "");
}

function observeBrowser(page) {
  const evidence = { pageErrors: [], consoleErrors: [], failedRequests: [], badResponses: [] };
  page.on("pageerror", (error) => evidence.pageErrors.push((error.stack || error.message).slice(0, 1200)));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const value = message.text();
    if (!/ERR_BLOCKED_BY_CLIENT|blockedbyclient/i.test(value)) evidence.consoleErrors.push(value.slice(0, 1200));
  });
  page.on("requestfailed", (request) => {
    const failure = request.failure()?.errorText || "request failed";
    if (!/ERR_BLOCKED_BY_CLIENT|blockedbyclient/i.test(failure)) {
      evidence.failedRequests.push({ url: request.url(), method: request.method(), failure });
    }
  });
  page.on("response", (response) => {
    if (response.status() < 400) return;
    if (new URL(response.url()).origin !== new URL(baseUrl).origin) return;
    evidence.badResponses.push({ url: response.url(), status: response.status() });
  });
  page.__auditEvidence = evidence;
  return evidence;
}

async function layoutProblems(page) {
  return page.evaluate(() => {
    const width = window.innerWidth;
    const elements = [...document.querySelectorAll("button, a, input, select, textarea, summary, img")]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return box.width > 0
          && box.height > 0
          && style.visibility !== "hidden"
          && style.display !== "none"
          && !element.classList.contains("sr-only")
          && element.getAttribute("aria-hidden") !== "true";
      });
    const overflow = elements
      .filter((element) => element.getBoundingClientRect().right > width + 1 || element.getBoundingClientRect().left < -1)
      .slice(0, 12)
      .map((element) => ({
        tag: element.tagName.toLowerCase(),
        label: (element.getAttribute("aria-label") || element.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80),
      }));
    const smallTargets = elements
      .filter((element) => ["BUTTON", "A", "SUMMARY"].includes(element.tagName))
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return box.width < 40 || box.height < 40;
      })
      .slice(0, 12)
      .map((element) => ({
        tag: element.tagName.toLowerCase(),
        label: (element.getAttribute("aria-label") || element.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80),
      }));
    return {
      documentOverflow: Math.max(0, document.documentElement.scrollWidth - width),
      overflowingControls: overflow,
      smallTargets,
    };
  });
}

/** Entrance fades (page-fade/fade-in) leave elements semi-transparent while
 * they run, which makes axe blend foreground/background into false contrast
 * failures (observed: accent button reported 4.16 mid-fade, 6.3 at rest).
 * Wait for them to finish before measuring anything. */
async function settleEntrance(page) {
  await page
    .waitForFunction(
      () =>
        !document
          .getAnimations()
          .some((animation) => animation.playState === "running" && ["page-fade", "fade-in"].includes(animation.animationName || "")),
      undefined,
      { timeout: 5_000 },
    )
    .catch(() => {});
}

async function auditState(page, viewportName, theme, label, report, fixtureName, destinationOverride) {
  const destination = destinationOverride ?? await verifyDestination(page, VISUAL_DESTINATIONS.find((item) => item.label === label));
  await settleEntrance(page);
  const actualTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  if (actualTheme !== theme) throw new Error(`Expected ${theme} theme, observed ${actualTheme || "unset"}.`);
  const layout = await layoutProblems(page);
  const buildStyleSnapshot = () => {
    let node = document.querySelector(".code-ide-status > button:first-child");
    const rows = [];
    for (let depth = 0; node && depth < 3; depth++, node = node.parentElement) {
      const style = getComputedStyle(node);
      rows.push({ tag: node.tagName, className: node.className, disabled: node.disabled ?? null, color: style.color, backgroundColor: style.backgroundColor, backgroundImage: style.backgroundImage, opacity: style.opacity, filter: style.filter, transition: style.transition });
    }
    return rows;
  };
  const beforeAccessibility = await page.evaluate(buildStyleSnapshot);
  let axeTimer;
  const accessibility = await Promise.race([
    new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze(),
    new Promise((_, reject) => {
      axeTimer = setTimeout(() => reject(new Error(`TimeoutError: axe analyze exceeded 45s on ${viewportName}/${theme}/${label}`)), 45_000);
    }),
  ]).finally(() => clearTimeout(axeTimer));
  const afterAccessibility = await page.evaluate(buildStyleSnapshot);
  const evidence = page.__auditEvidence;
  const browserEvidence = evidence ? {
    pageErrors: evidence.pageErrors.splice(0, 10),
    consoleErrors: evidence.consoleErrors.splice(0, 10),
    failedRequests: evidence.failedRequests.splice(0, 10),
    badResponses: evidence.badResponses.splice(0, 10),
  } : undefined;
  const shot = fixtureName ? (theme === "dark" ? `${viewportName}-fixture-${slug(fixtureName)}.png` : `${viewportName}-${theme}-fixture-${slug(fixtureName)}.png`) : `${viewportName}-${theme}-${slug(label)}.png`;
  await page.screenshot({ path: resolve(artifactDir, shot), fullPage: false, mask: [page.locator('time, [data-testid="message-timestamp"]')] });
  report.states.push({
    viewport: viewportName,
    theme,
    label,
    screenshot: shot,
    destination,
    layout,
    ...(browserEvidence ? { browser: browserEvidence } : {}),
    axe: {
      violations: accessibility.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        nodes: violation.nodes.length,
        targets: violation.nodes.map((node) => node.target),
        details: violation.nodes.map((node) => ({ target: node.target, html: node.html.slice(0, 500), failureSummary: node.failureSummary, any: node.any.map((check) => ({ message: check.message, data: check.data })), all: node.all.map((check) => ({ message: check.message, data: check.data })) })),
      })),
    },
    ...(beforeAccessibility.length ? { diagnostics: { buildSaveStyle: { beforeAccessibility, afterAccessibility } } } : {}),
  });
}

async function auditPublicRoute(context, viewportName, theme, route, report) {
  const page = await context.newPage();
  observeBrowser(page);
  try {
    await page.addInitScript((nextTheme) => {
      window.localStorage.setItem("amcos.theme.v1", nextTheme);
    }, theme);
    await page.goto(new URL(route.path, baseUrl).href, { waitUntil: "domcontentloaded", timeout: 45_000 });
    if (route.heading) {
      await page.getByRole("heading", { name: route.heading, exact: true }).first().waitFor({ state: "visible", timeout: 15_000 });
    } else {
      await page.locator(route.ready).first().waitFor({ state: "visible", timeout: 15_000 });
    }
    const destination = {
      verified: true,
      view: "public-route",
      ready: route.heading || route.ready,
      url: page.url(),
      scope: "public route shell and specified ready content; no side-effecting controls activated",
    };
    await auditState(page, viewportName, theme, route.label, report, undefined, destination);
  } finally {
    await page.close();
  }
}

async function openView(page, label, needsMore = false) {
  if (needsMore) {
    const more = page.locator("aside").getByRole("button", { name: "More", exact: true });
    if (!(await more.count())) throw new Error("More navigation control not found.");
    if (await more.getAttribute("aria-expanded") !== "true") await more.click();
    const panel = page.getByTestId("nav-more-panel");
    await panel.waitFor({ state: "visible", timeout: 10_000 });
    // The real More menu exposes the destination's visible label as its
    // accessible name (for example "Intelligence Layer"), not "Open …".
    const destinationButton = panel.getByRole("button", { name: label, exact: true }).first();
    if (!(await destinationButton.count())) throw new Error(`More navigation destination not found: ${label}`);
    await destinationButton.waitFor({ state: "visible", timeout: 10_000 });
    await destinationButton.click();
    await panel.waitFor({ state: "hidden", timeout: 10_000 });
    return;
  }
  const button = page.locator("aside").getByRole("button", { name: label, exact: true }).first();
  if (!(await button.count())) throw new Error(`Navigation control not found: ${label}`);
  await button.click();
}

const report = { schemaVersion: 1, baseUrl, generatedAt: new Date().toISOString(), revision, dirty, mode, fixtureOnly, environment: { engine: "chromium", version: null, mobile: "emulated viewport, not a physical device", authentication: fixtureOnly ? "synthetic fixture identity; no live account" : "not independently verified", serviceWorkers: "blocked", crossOriginRequests: "blocked", sameOriginDataAccess: readOnlyAudit ? "production API/auth/server-function routes blocked; only static documents and assets allowed" : "same-origin requests continue through isolated workspace routes", productionReadOnly: readOnlyAudit, targetCommit, tradingIframe: "blocked; outer paper-desk shell only", socialCompanion: "127.0.0.1:8765 blocked" }, blockedRoutes: [{ path: "/shared-chat", reason: "Requires a real share identifier; none supplied." }, { path: "/auth/callback", reason: "Requires provider callback code/state; OAuth intentionally not started." }], blockedRequests: [], states: [], failures: [] };
let browser = null;
try {
  browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  report.environment.version = browser.version();
} catch (error) {
  report.failures.push({ viewport: "startup", theme: "unknown", label: "Browser unavailable", error: (error instanceof Error ? error.message : String(error)).slice(0, 4000) });
}

if (browser) {
try {
  for (const viewport of viewports) {
    if (!fixtureOnly) {
    // axe opens an isolated helper page while it evaluates the document, so it
    // requires a BrowserContext rather than browser.newPage().
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, isMobile: viewport.isMobile, serviceWorkers: "block" });
    if (["127.0.0.1", "localhost"].includes(new URL(baseUrl).hostname)) await isolateWorkspace(context, baseUrl);
    const auditOrigin = new URL(baseUrl).origin;
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method().toUpperCase();
      const crossOrigin = url.origin !== auditOrigin;
      const apiOrAuthPath = /^\/(?:api(?:\/|$)|_serverFn(?:\/|$)|rpc(?:\/|$)|mcp(?:\/|$)|auth(?:\/|$)|oauth(?:\/|$))/i.test(url.pathname);
      const blockedMethod = readOnlyAudit && !["GET", "HEAD"].includes(method);
      const blockedProductionApi = readOnlyAudit && apiOrAuthPath;
      if (crossOrigin || blockedMethod || blockedProductionApi) {
        report.blockedRequests.push({
          url: url.href,
          method,
          reason: crossOrigin ? "cross-origin blocked" : blockedProductionApi ? "production API/auth/server-function blocked" : "non-GET/HEAD blocked",
        });
        return route.abort("blockedbyclient");
      }
      return route.fallback();
    });
    if (readOnlyAudit) {
      if (typeof context.routeWebSocket !== "function") {
        throw new Error("Production read-only audit requires WebSocket interception support; refusing to continue.");
      }
      await context.routeWebSocket("**/*", (socket) => {
        report.blockedRequests.push({ method: "WEBSOCKET", reason: "production read-only websocket blocked" });
        socket.close();
      });
    }
    for (const theme of themes) {
      const page = await context.newPage();
      observeBrowser(page);
      // Seed the app's persisted theme before React mounts. Mutating only the
      // data attribute after mount can be overwritten by the theme effect and
      // produces false light-mode failures on route changes.
      await page.addInitScript((nextTheme) => {
        window.localStorage.setItem("amcos.theme.v1", nextTheme);
      }, theme);
      await page.goto(new URL("/?section=command", baseUrl).href, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.evaluate((nextTheme) => { document.documentElement.dataset.theme = nextTheme; }, theme);
      await auditState(page, viewport.name, theme, "Chat home", report);

      try {
        await page.getByTestId("alerts-toggle").click();
        await page.getByTestId("alerts-panel").waitFor({ state: "visible", timeout: 10_000 });
        await auditState(page, viewport.name, theme, "Alerts", report);
        // The panel's outside-click catcher (fixed inset-0) covers the toggle,
        // so a second click is intercepted and times out — close with Escape,
        // which AnchoredCard handles on document keydown.
        await page.keyboard.press("Escape");
        await page.getByTestId("alerts-panel").waitFor({ state: "hidden", timeout: 10_000 });
      } catch (error) {
        report.failures.push({ viewport: viewport.name, theme, label: "Alerts", error: error instanceof Error ? error.message : String(error) });
      }

      for (const label of [...primaryViews, ...moreViews]) {
        try {
          if (viewport.isMobile) {
            const openMenu = page.getByRole("button", { name: "Open menu" });
            if (await openMenu.count()) await openMenu.click();
          }
          await openView(page, label, moreViews.includes(label));
          await auditState(page, viewport.name, theme, label, report);
        } catch (error) {
          report.failures.push({ viewport: viewport.name, theme, label, error: error instanceof Error ? error.message : String(error) });
        }
      }

      try {
        if (viewport.isMobile) {
          const openMenu = page.getByRole("button", { name: "Open menu" });
          if (await openMenu.count()) await openMenu.click();
        }
        await page.locator("aside button[aria-label='Open Settings']").click();
        await auditState(page, viewport.name, theme, "Settings", report);
      } catch (error) {
        report.failures.push({ viewport: viewport.name, theme, label: "Settings", error: error instanceof Error ? error.message : String(error) });
      }
      await page.close();
      for (const route of PUBLIC_ROUTES) {
        try {
          await auditPublicRoute(context, viewport.name, theme, route, report);
        } catch (error) {
          report.failures.push({ viewport: viewport.name, theme, label: route.label, path: route.path, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    await context.close();
    }
    for (const fixtureName of requestedFixtures) {
      for (const theme of ["dark", "light"]) {
        const fixtureContext = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, isMobile: viewport.isMobile, serviceWorkers: "block" });
        const fixture = VISUAL_FIXTURES[fixtureName];
        const transport = await installVisualFixture(fixtureContext, baseUrl, fixtureName);
        const page = await fixtureContext.newPage();
        observeBrowser(page);
        const browserErrors = [];
        page.on("pageerror", (error) => browserErrors.push(error.stack || error.message));
        page.on("console", (message) => { if (message.type() === "error") browserErrors.push(message.text()); });
        try {
          await page.addInitScript((selectedTheme) => window.localStorage.setItem("amcos.theme.v1", selectedTheme), theme);
          await page.goto(new URL(fixture.path, baseUrl).href, { waitUntil: "domcontentloaded" });
          if (fixture.action) await fixture.action(page);
          await page.getByText(fixture.expectedText, { exact: false }).filter({ visible: true }).first().waitFor({ state: "visible", timeout: 15_000 });
          await auditState(page, viewport.name, theme, fixture.destination, report, fixtureName);
          const captured = report.states.at(-1);
          captured.fixture = { id: fixtureName, synthetic: true, transport: transport.summary() };
        } catch (error) {
          const shot = theme === "dark" ? `${viewport.name}-fixture-${slug(fixtureName)}-failed.png` : `${viewport.name}-${theme}-fixture-${slug(fixtureName)}-failed.png`;
          await page.screenshot({ path: resolve(artifactDir, shot), fullPage: false }).catch(() => {});
          report.failures.push({ viewport: viewport.name, theme, label: fixtureName, screenshot: shot, browserErrors: browserErrors.slice(0, 10), error: error instanceof Error ? error.message : String(error) });
        }
        finally { await fixtureContext.close(); }
      }
    }
  }
} catch (error) {
  report.failures.push({ viewport: "startup", theme: "unknown", label: "Navigation sweep", error: error instanceof Error ? error.message : String(error) });
} finally {
  await browser.close();
}
}

report.evaluation = evaluateVisualReport(report, { policy, baseline, mode });
writeFileSync(resolve(artifactDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ mode, states: report.states.length, failures: report.failures.length, blockedRequests: report.blockedRequests.length, productionReadOnly: readOnlyAudit, releaseEligible: report.evaluation.releaseEligible, blocking: report.evaluation.blocking.length, artifactDir }));
process.exitCode = report.evaluation.exitCode;
