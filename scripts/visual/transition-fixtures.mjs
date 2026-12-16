/** Local production-UI transitions with synthetic storage/streams. No live API request is forwarded. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import { installVisualFixture, VISUAL_FIXTURES } from "./fixture-states.mjs";

const origin = new URL(process.env.BASE_URL || "http://127.0.0.1:4199").origin;
const output = resolve(process.env.VISUAL_ARTIFACT_DIR || "artifacts/visual-transitions");
mkdirSync(output, { recursive: true });
const report = { revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), dirty: Boolean(execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim()), generatedAt: new Date().toISOString(), synthetic: true, origin, checks: [], failures: [] };
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
report.browserVersion = browser.version();
const at = "2026-01-01T00:00:00.000Z";
const chat = (id, count) => ({ id, title: `Synthetic conversation ${id}`, memory: "off", temporary: false, autonomy: "ask", projectId: null, retrievalLog: [], messages: Array.from({ length: count }, (_, index) => ({ id: `${id}-${index}`, role: index % 2 ? "assistant" : "user", content: `Fixture ${id} message ${index}. ` + "This is synthetic text for reading-position and layout verification. ".repeat(7), at, ...(index % 2 ? { provider: "fixture", model: "synthetic-model" } : {}) })) });
const longHistory = 250;
const initialHistory = 100;
const lastLongMessage = `#message-long-a-${longHistory - 1}`;
const workspace = { ...VISUAL_FIXTURES["chat-interrupted"].workspace(), chats: [chat("long-a", longHistory), chat("long-b", 30)] };
const observations = {};
let startupPage;
async function observedState(page) {
  return page.evaluate(() => {
    const pane = document.querySelector("#chat-thread > section > .overflow-auto");
    const pagePane = document.querySelector('main.main-stage > div.min-h-0.flex-1');
    const drawer = document.querySelector('[aria-label="Workspace navigation"]');
    return { path: location.pathname + location.search, view: document.querySelector("#mind-workspace")?.dataset.view,
      pane: pane ? { top: pane.scrollTop, height: pane.scrollHeight, viewport: pane.clientHeight, tailDistance: pane.scrollHeight - pane.scrollTop - pane.clientHeight } : null,
      pagePane: pagePane ? { top: pagePane.scrollTop, height: pagePane.scrollHeight, viewport: pagePane.clientHeight, overflowAnchor: getComputedStyle(pagePane).overflowAnchor } : null,
      messageIds: [...document.querySelectorAll("article.turn")].map((node) => node.id),
      activeElement: document.activeElement?.outerHTML.slice(0, 500), selection: document.getSelection()?.toString(),
      drawer: drawer ? { role: drawer.getAttribute("role"), width: drawer.getBoundingClientRect().width, height: drawer.getBoundingClientRect().height } : null,
      streamStarted: window.__syntheticTurn?.started ?? 0 };
  });
}
async function navigate(page, path, view) {
  await page.evaluate((next) => { history.pushState(null, "", next); dispatchEvent(new PopStateEvent("popstate")); }, path);
  await page.locator(`#mind-workspace[data-view="${view}"]`).waitFor({ state: "visible" });
}
async function waitForVisualSettled(page) {
  await page.waitForFunction(() => {
    const runningTransitions = document.getAnimations().filter((animation) => {
      const timing = animation.effect?.getComputedTiming?.();
      return timing && Number.isFinite(timing.endTime) && animation.playState === "running";
    });
    return runningTransitions.length === 0;
  }, undefined, { timeout: 5000 });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function check(page, id, run) {
  try {
    const detail = await run();
    await waitForVisualSettled(page);
    const screenshot = `transition-${id}.png`; await page.screenshot({ path: resolve(output, screenshot), fullPage: false });
    report.checks.push({ id, status: "passed", detail: detail || null, observations: observations[id] || null, screenshot, visualSettled: true });
    console.log(`PASS ${id}`);
  } catch (error) {
    const screenshot = `transition-${id}-failed.png`; await page.screenshot({ path: resolve(output, screenshot), fullPage: false }).catch(() => {});
    report.failures.push({ id, status: "failed", error: error instanceof Error ? error.message : String(error), observations: { ...observations[id], afterFailure: await observedState(page).catch(() => null) }, screenshot });
    console.log(`FAIL ${id}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }
}
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: "block" });
  const transport = await installVisualFixture(context, origin, "chat-interrupted", { workspace });
  await context.addInitScript(() => {
    const realFetch = window.fetch.bind(window);
    window.__syntheticTurn = { started: 0, done: null };
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (url.origin !== location.origin || url.pathname !== "/api/mind/turn") return realFetch(input, init);
      if ((init?.method || "GET") === "GET") return new Response(JSON.stringify({ operationId: `1760000000000-${crypto.randomUUID()}` }), { headers: { "content-type": "application/json" } });
      if (init?.method !== "POST") return new Response("Fixture method refused", { status: 405 });
      const partial = "## Synthetic streamed heading\n\n```js\nconst fixture = ";
      const complete = "## Synthetic streamed heading\n\n```js\nconst fixture = true;\n```\n\n" + "Synthetic completed paragraph. ".repeat(120);
      const encoder = new TextEncoder();
      const stream = new ReadableStream({ start(controller) {
        window.__syntheticTurn.started++;
        controller.enqueue(encoder.encode(`event: delta\ndata: ${JSON.stringify({ text: partial })}\n\n`));
        window.__syntheticTurn.done = () => { controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify({ text: complete, provider: "fixture", model: "synthetic-model", usage: null, usedIds: [], requestId: "synthetic-no-provider" })}\n\n`)); controller.close(); };
      } });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    };
  });
  // Vite may invalidate its initial client graph while discovering dependencies.
  // Warm that graph in a separate page before measuring any workspace transition.
  const warmup = await context.newPage();
  startupPage = warmup;
  await warmup.goto(origin, { waitUntil: "domcontentloaded" });
  try {
    await warmup.locator('#mind-workspace[data-workspace-ready="true"]').waitFor({ timeout: 15000 });
  } catch {
    await warmup.reload({ waitUntil: "domcontentloaded" });
    await warmup.locator('#mind-workspace[data-workspace-ready="true"]').waitFor();
  }
  await warmup.close();
  const page = await context.newPage();
  startupPage = page;
  await page.goto(origin + "/?section=chat&chat=long-a", { waitUntil: "domcontentloaded" });
  await page.locator(lastLongMessage).waitFor();
  const pane = page.locator("#chat-thread > section > .overflow-auto");
  await check(page, "long-chat-reading-position", async () => {
    assert.equal(await page.locator("article.turn").count(), initialHistory);
    await pane.hover();
    await page.mouse.wheel(0, -5000);
    await page.getByRole("button", { name: "Jump to latest", exact: true }).waitFor();
    const before = await pane.evaluate((element) => element.scrollTop);
    observations["long-chat-reading-position"] = { expectedTop: before, before: await observedState(page) };
    await navigate(page, "/?section=chat&chat=long-b", "chat"); await page.locator("#message-long-b-29").waitFor();
    observations["long-chat-reading-position"].chatB = await observedState(page);
    await navigate(page, "/?section=chat&chat=long-a", "chat"); await page.locator(lastLongMessage).waitFor();
    await page.waitForFunction((expected) => Math.abs(document.querySelector("#chat-thread > section > .overflow-auto").scrollTop - expected) < 3, before, { timeout: 5000 });
    return { initialRenderedMessages: initialHistory, totalMessages: longHistory, restoredScrollTop: before, navigation: "same-document history route changes" };
  });
  await check(page, "earlier-and-reveal-message", async () => {
    await pane.evaluate((element) => { element.scrollTop = 0; });
    await page.getByRole("button", { name: `Load earlier messages (${longHistory - initialHistory})`, exact: true }).click();
    await page.waitForFunction((expected) => document.querySelectorAll("article.turn").length === expected, initialHistory * 2);
    assert.equal(await page.locator("#message-long-a-0").count(), 0, "The oldest message must still be outside the render window before reveal.");
    await page.getByRole("button", { name: "Search workspace", exact: true }).click();
    await page.getByRole("combobox", { name: "Search", exact: true }).fill("Fixture long-a message 0.");
    await page.locator('[id="palette-hit-chat-long-a-message-long-a-0"]').click();
    await page.locator("#message-long-a-0").waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "message-long-a-0", undefined, { timeout: 5000 });
    return { afterLoadEarlier: initialHistory * 2, revealedOldestMessage: true };
  });
  await check(page, "stream-to-markdown-tail", async () => {
    await page.getByRole("button", { name: "Jump to latest", exact: true }).click();
    observations["stream-to-markdown-tail"] = { beforeSend: await observedState(page) };
    const composer = page.locator("form.thread-composer");
    await composer.getByRole("textbox", { name: "Message", exact: true }).fill("Run the synthetic stream layout fixture");
    await composer.getByRole("button", { name: "Send", exact: true }).click();
    await page.waitForFunction(() => window.__syntheticTurn.started === 1, undefined, { timeout: 10000 });
    await page.getByText("Synthetic streamed heading", { exact: false }).filter({ visible: true }).first().waitFor();
    observations["stream-to-markdown-tail"].partial = await observedState(page);
    await page.evaluate(() => window.__syntheticTurn.done());
    await page.getByRole("heading", { name: "Synthetic streamed heading", exact: true }).waitFor();
    await page.waitForFunction(() => { const p = document.querySelector("#chat-thread > section > .overflow-auto"); return p.scrollHeight - p.scrollTop - p.clientHeight < 4; }, undefined, { timeout: 5000 });
    return { stream: "in-page synthetic ReadableStream", liveProviderCalls: 0, completionProvider: "fixture" };
  });
  await check(page, "chat-composer-queue-follows-success", async () => {
    const composer = page.locator("form.thread-composer");
    const draft = composer.getByRole("textbox", { name: "Message", exact: true });
    await draft.fill("Synthetic first request for the new queue");
    await composer.getByRole("button", { name: "Send", exact: true }).click();
    await page.waitForFunction(() => window.__syntheticTurn.started === 2);
    const queuedLongText = "https://example.test/" + "unbroken-segment-".repeat(32);
    await draft.fill(queuedLongText);
    await composer.getByRole("button", { name: "Queue", exact: true }).click();
    assert.equal(await draft.inputValue(), "");
    const list = composer.getByRole("button", { name: "Open chat queue, 1 waiting", exact: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await list.click();
    const queueDialog = page.getByRole("dialog", { name: "Chat queue" });
    await queueDialog.getByText("Waiting", { exact: true }).waitFor();
    const mobileBounds = await queueDialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const row = element.querySelector(".queue-row");
      const rowRect = row?.getBoundingClientRect();
      return {
        left: rect.left, right: rect.right, width: rect.width,
        clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
        rowLeft: rowRect?.left ?? null, rowRight: rowRect?.right ?? null,
        pageWidth: document.documentElement.scrollWidth,
      };
    });
    assert.ok(mobileBounds.left >= 0 && mobileBounds.right <= 390, `Queue panel escaped the 390px mobile viewport: ${JSON.stringify(mobileBounds)}`);
    assert.ok(mobileBounds.scrollWidth <= mobileBounds.clientWidth + 1, `Queue panel has horizontal overflow: ${JSON.stringify(mobileBounds)}`);
    assert.ok((mobileBounds.rowLeft ?? -1) >= mobileBounds.left && (mobileBounds.rowRight ?? 9999) <= mobileBounds.right, `Queue row escaped its parent: ${JSON.stringify(mobileBounds)}`);
    assert.ok(mobileBounds.pageWidth <= 390, `Queue panel expanded the document width: ${JSON.stringify(mobileBounds)}`);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const desktopBounds = await queueDialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width, pageWidth: document.documentElement.scrollWidth };
    });
    assert.ok(desktopBounds.left >= 0 && desktopBounds.right <= 1440, `Queue panel escaped the desktop viewport: ${JSON.stringify(desktopBounds)}`);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open chat queue, 1 waiting");
    assert.equal(await page.evaluate(() => window.__syntheticTurn.started), 2);
    await page.evaluate(() => window.__syntheticTurn.done());
    await page.waitForFunction(() => window.__syntheticTurn.started === 3);
    await page.getByText(queuedLongText, { exact: true }).waitFor();
    await page.evaluate(() => window.__syntheticTurn.done());
    await composer.getByRole("button", { name: "Open chat queue, 0 waiting", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__syntheticTurn.started), 3);
    return { followUpRequests: 1, focusReturned: true, liveProviderCalls: 0 };
  });
  await check(page, "chat-queue-holds-attached-follow-up", async () => {
    const composer = page.locator("form.thread-composer");
    const draft = composer.getByRole("textbox", { name: "Message", exact: true });
    await draft.fill("Synthetic request before the attached follow-up");
    await composer.getByRole("button", { name: "Send", exact: true }).click();
    await page.waitForFunction(() => window.__syntheticTurn.started === 4);
    const name = "chat-follow-up.png";
    await page.getByTestId("composer-image-input").setInputFiles({ name, mimeType: "image/png", buffer: await page.screenshot() });
    await composer.getByRole("img", { name, exact: true }).waitFor();
    await draft.fill("Review this attachment before sending");
    await composer.getByRole("button", { name: "Queue", exact: true }).click();
    await composer.getByRole("button", { name: "Open chat queue, 1 waiting", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Chat queue" });
    await sheet.getByText("Held for review", { exact: true }).waitFor();
    await sheet.getByText(`Attachments: ${name}`, { exact: true }).waitFor();
    await page.evaluate(() => window.__syntheticTurn.done());
    await sheet.getByRole("button", { name: "To draft", exact: true }).click();
    await composer.getByRole("img", { name, exact: true }).waitFor();
    assert.equal(await draft.inputValue(), "Review this attachment before sending");
    assert.equal(await page.evaluate(() => window.__syntheticTurn.started), 4);
    return { attachedFollowUpHeld: true, composerRestored: true, additionalRequests: 0 };
  });
  await check(page, "chat-composer-long-text-capture-and-remove", async () => {
    const composer = page.locator("form.thread-composer");
    const draft = composer.getByRole("textbox", { name: "Message", exact: true });
    const oldImage = composer.getByRole("button", { name: "Remove chat-follow-up.png", exact: true });
    if (await oldImage.count()) await oldImage.click();
    await draft.fill("");
    const source = "Chat composer long prompt 🧠\n" + "Preserve every line and Unicode character 🚀.\n".repeat(260);
    const prevented = await draft.evaluate((element, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    }, source);
    assert.equal(prevented, true, "Chat composer must capture long text before default paste");
    assert.equal(await draft.inputValue(), "");
    const staged = composer.getByTestId("staged-long-text-actions");
    await staged.waitFor({ state: "visible" });
    await staged.getByText(/Send includes the full text/).waitFor();
    await staged.getByRole("button", { name: "Remove", exact: true }).click();
    await staged.waitFor({ state: "detached" });
    assert.equal(await draft.inputValue(), "", "Removing the staged text must leave the draft unchanged");
    return { chatComposerCapture: true, longTextNotDuplicated: true, stagedRemoval: true, requestsSent: 0 };
  });
  await check(page, "build-buffer-symbol-and-dependency", async () => {
    await navigate(page, "/?section=build", "build");
    const sections = page.getByRole("navigation", { name: "Build sections" });
    await sections.getByRole("button", { name: "Task", exact: true }).click();
    await page.getByText("Workspace and advanced controls", { exact: true }).click();
    await page.getByRole("button", { name: "Browse", exact: true }).click();
    await sections.getByRole("button", { name: "Editor", exact: true }).click();
    await page.getByRole("complementary", { name: "File tree", exact: true }).getByRole("button", { name: "fixture.ts", exact: true }).click();
    await page.getByText("Symbols and dependencies · current buffer", { exact: true }).click();
    await page.getByRole("button", { name: "fixture · function · exported · line 2", exact: true }).waitFor();
    await page.locator('.cm-content[contenteditable="true"]').fill('import { dependency } from "./dependency";\nexport function renamedFixture() { return dependency; }\n');
    await page.getByRole("button", { name: "renamedFixture · function · exported · line 2", exact: true }).click();
    await page.waitForFunction(() => document.getSelection()?.toString() === "renamedFixture", undefined, { timeout: 5000 });
    await page.getByText("Showing unsaved draft syntax.", { exact: false }).waitFor();
    await page.getByRole("button", { name: "Open dependency.ts", exact: true }).click();
    await page.getByRole("tablist", { name: "Open files", exact: true }).getByRole("tab", { name: "dependency.ts", exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('.cm-content[contenteditable="true"]')?.textContent.includes("export const dependency = 1;"));
    assert.equal(await page.getByRole("tablist", { name: "Open files", exact: true }).getByRole("tab", { name: "dependency.ts", exact: true }).getAttribute("aria-selected"), "true");
    await page.getByRole("tablist", { name: "Open files", exact: true }).getByRole("tab", { name: "fixture.ts •", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.cm-content[contenteditable="true"]')?.textContent.includes("renamedFixture"));
    return { language: "TypeScript", selectedSymbol: "renamedFixture", unsavedDraftRetained: true, relatedFile: "dependency.ts", relatedWorkspace: "hosted", apiResponses: "synthetic read/list only; no provider or file writes" };
  });
  report.desktopTransport = transport.summary(); await context.close();

  for(const viewport of [{width:1440,height:900},{width:390,height:844}]) {
    const catalogueContext=await browser.newContext({viewport,serviceWorkers:"block",reducedMotion:"reduce",isMobile:viewport.width<500});
    const catalogueTransport=await installVisualFixture(catalogueContext,origin,"plugins-connected");
    const cataloguePage=await catalogueContext.newPage();
    await cataloguePage.goto(origin+"/?section=connected",{waitUntil:"domcontentloaded"});
    await cataloguePage.locator('#mind-workspace[data-workspace-ready="true"]').waitFor();
    await check(cataloguePage,`connector-marketplace-${viewport.width}`,async()=>{
      let stage = "Marketplace fixture initialisation";
      try {
      const pane=cataloguePage.getByTestId("plugins-pane");
      // The connected route now opens directly into the discovery catalogue.
      // Assert that state instead of clicking the optional quick-action entry:
      // the quick-action rail is intentionally absent on narrow/mobile layouts.
      const closeBrowse=pane.getByRole("button",{name:"Close browse",exact:true});
      stage = "Browse integrations initial state";
      if (!(await closeBrowse.isVisible().catch(()=>false))) {
        await pane.getByRole("button",{name:"Browse integrations",exact:true}).click();
      }
      await closeBrowse.waitFor({state:"visible"});
      const summary=pane.getByRole("group",{name:"Integration connection summary",exact:true});
      stage = "Integration summary render";
      await summary.waitFor();
      assert.equal(await summary.locator(":scope > span").count(),5,"The saved connection summary should show all five account-state counts, including needs-setup.");
      const toolbarSearch=pane.getByRole("textbox",{name:"Search plugins",exact:true});
      stage = "Search field visibility";
      assert.equal(await toolbarSearch.isVisible(),true);
      const directory=pane.getByRole("region",{name:"Connector directory",exact:true});
      for(const source of ["Publisher directory","MCP Registry","OpenAPI catalog","Pipedream components","NPM packages"]) {
        stage = `Discovery source chip: ${source}`;
        await directory.getByText(source,{exact:true}).waitFor();
      }
      const sourceTabs=directory.getByRole("group",{name:"Browse connector sources",exact:true});
      assert.equal(await sourceTabs.getByRole("button").count(),7);
      stage = "Public packages tab click";
      await sourceTabs.getByRole("button",{name:"Public packages",exact:true}).click();
      stage = "Public packages empty state";
      await directory.getByText("Enter at least two characters to search the live public NPM package registry.",{exact:true}).waitFor();
      stage = "Component library tab click";
      await sourceTabs.getByRole("button",{name:"Component library",exact:true}).click();
      const library=directory.getByRole("region",{name:"Discover source components",exact:true});
      stage = "Component catalogue initial load";
      await library.getByText(/3,399 of 3,399 component packages/).waitFor();
      assert.equal(await library.locator("article").count(),12);
      stage = "Component catalogue next-page click";
      await library.getByRole("button",{name:"Next",exact:true}).click();
      await library.getByText(/Page 2 of/).waitFor();
      const search=toolbarSearch;
      stage = "GitHub catalogue search";
      await search.fill("github");
      stage = "GitHub component card render";
      await library.getByRole("heading",{name:"GitHub",exact:true}).waitFor();
      const card=library.locator("article").filter({has:cataloguePage.getByRole("heading",{name:"GitHub",exact:true})}).first();
      assert.equal(await card.locator("img").getAttribute("src"),"/brand/logos/github.svg");
       assert.equal(await card.evaluate(node=>getComputedStyle(node).backgroundImage),"none","Catalogue rows must not inherit repeated decorative card textures.");
      const source=await card.getByRole("link",{name:/View component source/}).getAttribute("href");
      assert.match(source,/^https:\/\/github\.com\/PipedreamHQ\/pipedream\/tree\/[a-f0-9]{40}\/components\/github$/);
      await card.getByRole("button",{name:"Connect",exact:true}).waitFor();
      stage = "Supported native setup filter";
      await library.getByRole("checkbox",{name:"Show only supported native setups",exact:true}).check();
      await library.getByText(/Native setup available/).first().waitFor();
      assert.equal(await library.locator("article").count(),await library.getByText(/Native setup available/).count(),"The filter must exclude discovery-only packages.");
      await cataloguePage.screenshot({path:resolve(output,`connector-catalogue-${viewport.width}.png`)});
      stage = "Supabase alias search";
      await search.fill("superbase");
      const supabase=library.locator("article").filter({has:cataloguePage.getByRole("heading",{name:"Supabase",exact:true})}).first();
      stage = "Supabase setup action click";
      await supabase.getByRole("button",{name:"Set up connection",exact:true}).click();
      const endpoint=cataloguePage.getByRole("textbox",{name:"MCP server address",exact:true});
      stage = "MCP endpoint field render";
      await endpoint.waitFor();
      assert.equal(await endpoint.inputValue(),"https://mcp.supabase.com/mcp?read_only=true");
      stage = "API directory tab click";
      await directory.getByRole("button",{name:"API directory",exact:true}).click();
      stage = "Apple API search";
      await search.fill("apple.com");
      const api=directory.getByRole("region",{name:"Discover API specifications",exact:true});
      stage = "Apple API publisher expansion";
      await api.locator("summary").filter({hasText:"apple.com"}).first().click();
      stage = "Review API button click";
      await api.getByRole("button",{name:"Review API",exact:true}).first().click();
      stage = "Load API operations click";
      await api.getByRole("button",{name:"Load API operations",exact:true}).click();
      stage = "Fixture API operation select";
      await api.getByRole("button",{name:/Fixture metadata read/}).click();
      const save=api.getByRole("button",{name:"Save connection",exact:true});
      assert.ok(await save.isDisabled(),"The connection must require explicit review before saving.");
      stage = "Publisher review checkbox";
      await api.getByRole("checkbox",{name:/I reviewed the publisher endpoint/}).check();
      assert.ok(await save.isEnabled(),"The reviewed synthetic setup must become actionable.");
      await cataloguePage.screenshot({path:resolve(output,`connector-api-review-${viewport.width}.png`)});
      const layout=await cataloguePage.evaluate(()=>({viewport:document.documentElement.clientWidth,document:document.documentElement.scrollWidth,catalogue:document.querySelector('[aria-label="Connector directory"]')?.getBoundingClientRect().width}));
      assert.ok(layout.document<=layout.viewport+1,`Document overflows: ${JSON.stringify(layout)}`);
      assert.ok(layout.catalogue<=layout.viewport+1,"Connector directory exceeds viewport");
      return {viewport,sourcePackages:3399,pageSize:12,searchAndPagination:true,actualLocalLogo:true,nativeSetupRoute:true,supportedOnlyFilter:true,apiReviewGate:true,layout,providerCalls:0,fixture:"Public catalogue asset plus synthetic account and contract metadata; no external operation saved or invoked."};
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`Marketplace stage [${stage}]: ${detail}`);
      }
    });
    report[`connectorCatalogue${viewport.width}Transport`]=catalogueTransport.summary();
    await catalogueContext.close();
  }

  const queueContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, serviceWorkers: "block", reducedMotion: "reduce" });
  const queueBase = VISUAL_FIXTURES["chat-interrupted"].workspace();
  const queueWorkspace = { ...queueBase, projects: [{ id: "queue-project", name: "Queue fixture", createdAt: at }, { id: "queue-other", name: "Other fixture", createdAt: at }] };
  const queueTransport = await installVisualFixture(queueContext, origin, "chat-interrupted", { workspace: queueWorkspace, preserveOnReload: true });
  const queuePage = await queueContext.newPage();
  let buildSubmissions = 0;
  queuePage.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/mind/build/session") buildSubmissions++;
  });
  await queuePage.goto(origin, { waitUntil: "domcontentloaded" });
  await check(queuePage, "home-and-work-queues-review-and-reload", async () => {
    await queuePage.locator('#mind-workspace[data-workspace-ready="true"]').waitFor();
    const home = queuePage.getByTestId("home-command");
    await home.fill("Synthetic held Home draft");
    await queuePage.getByRole("button", { name: "Queue", exact: true }).click();
    await queuePage.reload({ waitUntil: "domcontentloaded" });
    await queuePage.getByRole("button", { name: "Open new chat queue, 1 waiting", exact: true }).click();
    const homeSheet = queuePage.getByRole("dialog", { name: "New chat queue" });
    assert.equal(await homeSheet.locator(".queue-sheet").evaluate(element => getComputedStyle(element).animationName), "none");
    await homeSheet.getByRole("button", { name: "To draft", exact: true }).click();
    assert.equal(await home.inputValue(), "Synthetic held Home draft");
    await navigate(queuePage, "/?section=build&workProject=queue-project", "build");
    await queuePage.waitForFunction(() => document.querySelector('select[aria-label="Work project"]')?.disabled === false);
    const field = queuePage.getByRole("textbox", { name: "Coding task", exact: true });
    await field.fill("First synthetic task");
    await queuePage.getByRole("button", { name: "Queue", exact: true }).click();
    await field.fill("Second synthetic task");
    await queuePage.getByRole("button", { name: "Queue", exact: true }).click();
    await queuePage.getByRole("button", { name: "Open work and build queue, 2 waiting", exact: true }).click();
    const sheet = queuePage.getByRole("dialog", { name: "Work and Build queue" });
    await sheet.getByRole("button", { name: "Move queued message 2 up", exact: true }).click();
    await sheet.getByTestId("cued-message").first().getByRole("button", { name: "Edit", exact: true }).click();
    await sheet.getByRole("textbox", { name: "Edit queued message 1" }).fill("Edited next synthetic task");
    await sheet.getByRole("button", { name: "Save edit", exact: true }).click();
    await sheet.getByRole("button", { name: "Close queue", exact: true }).click();
    await queuePage.getByRole("combobox", { name: "Work project", exact: true }).selectOption("queue-other");
    await queuePage.getByRole("button", { name: "Open work and build queue, 0 waiting", exact: true }).waitFor();
    await queuePage.getByRole("combobox", { name: "Work project", exact: true }).selectOption("queue-project");
    await queuePage.getByRole("button", { name: "Open work and build queue, 2 waiting", exact: true }).waitFor();
    await queuePage.reload({ waitUntil: "domcontentloaded" });
    await queuePage.getByRole("button", { name: "Open work and build queue, 2 waiting", exact: true }).click();
    await sheet.getByTestId("cued-message").first().getByText("Edited next synthetic task", { exact: true }).waitFor();
    await queuePage.screenshot({ path: resolve(output, "transition-work-queue-sheet.png") });
    await sheet.getByTestId("cued-message").first().getByRole("button", { name: "To draft", exact: true }).click();
    assert.equal(await field.inputValue(), "Edited next synthetic task");
    await queuePage.getByRole("button", { name: "Open work and build queue, 1 waiting", exact: true }).click();
    assert.equal(await sheet.getByRole("button", { name: "To draft", exact: true }).isDisabled(), true);
    await sheet.getByRole("button", { name: "Remove queued message 1", exact: true }).click();
    await sheet.getByText("The queue is empty.", { exact: true }).waitFor();
    await sheet.getByRole("button", { name: "Close queue", exact: true }).click();
    assert.equal(await field.inputValue(), "Edited next synthetic task");
    assert.equal(buildSubmissions, 0);
    return { reducedMotion: true, mobileWidth: 390, projectIsolation: true, reload: true, buildSubmissions };
  });
  await check(queuePage, "work-queue-attachments-restored-after-reload", async () => {
    const task = queuePage.getByRole("textbox", { name: "Coding task", exact: true });
    await task.fill("");
    const image = { name: "queue-reference.png", mimeType: "image/png", buffer: await queuePage.screenshot() };
    await queuePage.getByTestId("composer-image-input").setInputFiles(image);
    const file = { name: "queue-scope.txt", mimeType: "text/plain", buffer: Buffer.from("Retain this exact excerpt.") };
    await queuePage.locator('input[type="file"][accept$="image/*"]').setInputFiles(file);
    await queuePage.getByRole("button", { name: "Remove queue-reference.png", exact: true }).waitFor();
    await queuePage.getByRole("button", { name: "Remove queue-scope.txt", exact: true }).waitFor();

    await queuePage.evaluate(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (this === sessionStorage && key.endsWith(".queue")) throw new DOMException("Fixture limit", "QuotaExceededError");
        return setItem.call(this, key, value);
      };
      window.restoreQueueStorage = () => { Storage.prototype.setItem = setItem; };
    });
    const queue = queuePage.getByRole("button", { name: "Queue", exact: true });
    await queue.click();
    await queuePage.getByText("Browser storage is full or unavailable. Your task and attachments are still in the composer.", { exact: true }).waitFor();
    assert.equal(await queuePage.getByRole("button", { name: "Remove queue-reference.png", exact: true }).isVisible(), true);
    await queuePage.evaluate(() => window.restoreQueueStorage());
    await queue.click();
    await queuePage.getByRole("button", { name: "Remove queue-reference.png", exact: true }).waitFor({ state: "detached" });
    await queuePage.reload({ waitUntil: "domcontentloaded" });
    await queuePage.getByRole("button", { name: "Open work and build queue, 1 waiting", exact: true }).click();
    const sheet = queuePage.getByRole("dialog", { name: "Work and Build queue" });
    await sheet.getByText("Attachments: queue-scope.txt, queue-reference.png", { exact: true }).waitFor();
    await sheet.getByText("Held for review", { exact: true }).waitFor();
    await sheet.getByRole("button", { name: "To draft", exact: true }).click();
    await queuePage.getByRole("img", { name: "queue-reference.png", exact: true }).waitFor();
    await queuePage.getByRole("button", { name: "Remove queue-scope.txt", exact: true }).waitFor();
    assert.equal(await task.inputValue(), "");
    assert.equal(buildSubmissions, 0);
    return { sameTabReload: true, quotaFailureKeptInput: true, restoredTextFileAndImage: true, buildSubmissions };
  });
  await check(queuePage, "work-browser-handoff-and-scoped-screenshot", async () => {
    const activity = queuePage.getByTestId("browser-activity");
    await queuePage.evaluate(() => {
      window.browserOpenRequests = [];
      window.browserOpenOriginal = window.open;
      window.open = (...args) => { window.browserOpenRequests.push(args); return null; };
    });
    try {
      await activity.getByRole("button", { name: "Browser", exact: true }).click();
    const website = queuePage.getByRole("dialog", { name: "Open a website" });
    const address = website.getByRole("textbox", { name: "Website address" });
    await address.fill("https://example.com/review");
    await website.getByRole("button", { name: "Open in browser", exact: true }).click();
    await queuePage.getByRole("dialog", { name: "Continue in your browser" }).getByRole("button", { name: "I’m back", exact: true }).click();
    await activity.getByText("Returned by you", { exact: true }).waitFor();
    assert.deepEqual(await queuePage.evaluate(() => window.browserOpenRequests), [["https://example.com/review", "_blank", "noopener,noreferrer"]]);
    await activity.getByText("Returned by you", { exact: true }).click();
    const file = { name: "work-browser-fixture.png", mimeType: "image/png", buffer: await queuePage.screenshot() };
    const chooser = queuePage.waitForEvent("filechooser");
    await activity.getByRole("button", { name: "Add screenshot to this step", exact: true }).click();
    await (await chooser).setFiles(file);
    const review = queuePage.getByRole("dialog", { name: "Review screenshot" });
    await review.getByRole("img", { name: file.name, exact: true }).waitFor();
    await review.getByRole("button", { name: "Save screenshot", exact: true }).click();
    const image = activity.getByRole("img", { name: "Screenshot of https://example.com", exact: true });
    await image.waitFor();
    const projects = queuePage.getByRole("combobox", { name: "Work project", exact: true });
    await projects.selectOption("queue-other");
    await queuePage.waitForFunction(() => new URL(location.href).searchParams.get("workProject") === "queue-other");
    assert.equal(await image.count(), 0);
    await projects.selectOption("queue-project");
    await image.waitFor();
    assert.equal(buildSubmissions, 0);
    return { personalBrowserHandoff: true, returnedReceipt: true, screenshotReviewed: true, projectIsolation: true, actualExternalRequests: 0 };
    } finally {
      await queuePage.evaluate(() => {
        if (typeof window.browserOpenOriginal === "function") window.open = window.browserOpenOriginal;
        delete window.browserOpenOriginal;
      });
    }
  });
  await check(queuePage, "work-approved-plan-follow-up", async () => {
    const domain = queuePage.getByTestId("build-workspace");
    for (const name of ["Remove queue-scope.txt", "Remove queue-reference.png"]) {
      const entry = domain.getByRole("button", { name, exact: true });
      if (await entry.count()) await entry.click();
    }
    await queuePage.evaluate(() => {
      const fetchBefore = window.fetch.bind(window);
      window.workPlanAttempts = [];
      window.workPlanningReceiptReads = [];
      window.workPlanningReceiptState = "processing_or_unknown";
      window.fetch = async (input, init) => {
        const url = new URL(typeof input === "string" ? input : input.url, location.href);
        if (url.origin !== location.origin || url.pathname !== "/api/mind/turn") return fetchBefore(input, init);
        if (init?.method === "GET" && url.searchParams.has("operationId")) {
          window.workPlanningReceiptReads.push(url.searchParams.get("operationId"));
          return Response.json({ ownerId: "dev-user", state: window.workPlanningReceiptState });
        }
        if (init?.method !== "POST") {
          if (window.holdNextWorkPlanId) {
            window.holdNextWorkPlanId = false;
            await new Promise(resolve => { window.releaseWorkPlanId = resolve; });
          }
          return Response.json({ operationId: `1760000000000-${crypto.randomUUID()}` });
        }
        window.workPlanAttempts.push(JSON.parse(init.body));
        window.latestWorkPlanId = new Headers(init.headers).get("x-mind-turn-id");
        return new Response(new ReadableStream({ start(controller) {
          window.failWorkPlan = () => controller.close();
          window.finishWorkPlan = () => {
            controller.enqueue(new TextEncoder().encode(`event: done\ndata: ${JSON.stringify({ text: "Follow-up plan fixture completed", model: "fixture", provider: "grok", usage: null, usedIds: [] })}\n\n`));
            controller.close();
          };
        } }), { headers: { "content-type": "text/event-stream" } });
      };
    });
    const field = domain.getByRole("textbox", { name: "Coding task", exact: true });
    await field.fill("Start the current plan fixture");
    await domain.getByRole("button", { name: "Plan with Grok", exact: true }).click();
    await queuePage.waitForFunction(() => window.workPlanAttempts.length === 1);
    await field.fill("Review only the next plan");
    await domain.getByRole("button", { name: "Queue", exact: true }).click();
    await domain.getByRole("button", { name: "Open work and build queue, 1 waiting", exact: true }).click();
    const sheet = queuePage.getByRole("dialog", { name: "Work and Build queue" });
    await sheet.getByText("Review automatic plan", { exact: true }).click();
    await sheet.getByRole("button", { name: "Approve one follow-up plan", exact: true }).click();
    assert.equal(await queuePage.evaluate(() => window.workPlanAttempts.length), 1);
    await queuePage.evaluate(() => window.finishWorkPlan());
    await queuePage.waitForFunction(() => window.workPlanAttempts.length === 2);
    const attempt = await queuePage.evaluate(() => window.workPlanAttempts[1]);
    assert.equal(attempt.projectId, "queue-project");
    assert.ok(attempt.text.endsWith("Review only the next plan"));
    assert.equal(buildSubmissions, 0);
    await queuePage.evaluate(() => window.finishWorkPlan());
    await sheet.getByText("The queue is empty.", { exact: true }).waitFor();
    await sheet.getByRole("button", { name: "Close queue", exact: true }).click();
    await field.fill("Start the cancellation fixture");
    await domain.getByRole("button", { name: "Plan with Grok", exact: true }).click();
    await queuePage.waitForFunction(() => window.workPlanAttempts.length === 3);
    await field.fill("Keep this follow-up held");
    await domain.getByRole("button", { name: "Queue", exact: true }).click();
    await domain.getByRole("button", { name: "Open work and build queue, 1 waiting", exact: true }).click();
    await sheet.getByText("Review automatic plan", { exact: true }).click();
    await sheet.getByRole("button", { name: "Approve one follow-up plan", exact: true }).click();
    await sheet.getByRole("button", { name: "Cancel approved follow-up", exact: true }).click();
    await queuePage.evaluate(() => window.finishWorkPlan());
    await sheet.getByText("Review automatic plan", { exact: true }).waitFor({ state: "detached" });
    await sheet.getByText("Held for review", { exact: true }).waitFor();
    assert.equal(await queuePage.evaluate(() => window.workPlanAttempts.length), 3);
    await sheet.getByRole("button", { name: "Close queue", exact: true }).click();
    await field.fill("Start the stale branch fixture");
    await domain.getByRole("button", { name: "Plan with Grok", exact: true }).click();
    await queuePage.waitForFunction(() => window.workPlanAttempts.length === 4);
    await domain.getByRole("button", { name: "Open work and build queue, 1 waiting", exact: true }).click();
    await sheet.getByText("Review automatic plan", { exact: true }).click();
    await sheet.getByRole("button", { name: "Approve one follow-up plan", exact: true }).click();
    await sheet.getByRole("button", { name: "Close queue", exact: true }).click();
    const branch = domain.getByRole("textbox", { name: "Target Git branch", exact: true });
    const originalBranch = await branch.inputValue();
    await branch.fill("fixture-changed-branch");
    await branch.fill(originalBranch);
    await domain.getByRole("button", { name: "Open work and build queue, 1 waiting", exact: true }).click();
    await sheet.getByText("Held for review", { exact: true }).waitFor();
    assert.equal(await sheet.getByText("Review automatic plan", { exact: true }).count(), 0);
    await queuePage.evaluate(() => window.finishWorkPlan());
    await domain.getByText("Grok returned a plan. No file was written.", { exact: true }).waitFor();
    assert.equal(await queuePage.evaluate(() => window.workPlanAttempts.length), 4);
    await sheet.getByRole("button", { name: "Close queue", exact: true }).click();
    await field.fill("Start the lost receipt fixture");
    await domain.getByRole("button", { name: "Plan with Grok", exact: true }).click();
    await queuePage.waitForFunction(() => window.workPlanAttempts.length === 5);
    await domain.getByRole("button", { name: "Open work and build queue, 1 waiting", exact: true }).click();
    await sheet.getByText("Review automatic plan", { exact: true }).click();
    await sheet.getByRole("button", { name: "Approve one follow-up plan", exact: true }).click();
    await queuePage.evaluate(() => window.finishWorkPlan());
    await queuePage.waitForFunction(() => window.workPlanAttempts.length === 6);
    await queuePage.evaluate(() => window.failWorkPlan());
    const checkReceipt = sheet.getByRole("button", { name: "Check planning receipt", exact: true });
    await checkReceipt.click();
    await sheet.getByText("The earlier outcome is still unconfirmed. No new request was sent.", { exact: true }).waitFor();
    await queuePage.evaluate(() => { window.workPlanningReceiptState = "not_dispatched"; });
    await checkReceipt.click();
    await sheet.getByText("The earlier request was not dispatched. The draft is held for review.", { exact: true }).waitFor();
    assert.deepEqual(await queuePage.evaluate(() => window.workPlanningReceiptReads),
      await queuePage.evaluate(() => [window.latestWorkPlanId, window.latestWorkPlanId]));
    assert.equal(await queuePage.evaluate(() => window.workPlanAttempts.length), 6);
    await sheet.getByRole("button", { name: "Remove queued message 1", exact: true }).click();
    await sheet.getByRole("button", { name: "Close queue", exact: true }).click();
    await field.fill("Start the late visibility fixture");
    await domain.getByRole("button", { name: "Plan with Grok", exact: true }).click();
    await queuePage.waitForFunction(() => window.workPlanAttempts.length === 7);
    await field.fill("Hold this draft if the tab goes into the background");
    await domain.getByRole("button", { name: "Queue", exact: true }).click();
    await domain.getByRole("button", { name: "Open work and build queue, 1 waiting", exact: true }).click();
    await sheet.getByText("Review automatic plan", { exact: true }).click();
    await sheet.getByRole("button", { name: "Approve one follow-up plan", exact: true }).click();
    await queuePage.evaluate(() => { window.holdNextWorkPlanId = true; window.finishWorkPlan(); });
    await queuePage.waitForFunction(() => typeof window.releaseWorkPlanId === "function");
    await queuePage.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
      Reflect.deleteProperty(document, "hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      window.releaseWorkPlanId();
    });
    await sheet.getByText("Held for review", { exact: true }).waitFor();
    assert.equal(await queuePage.evaluate(() => window.workPlanAttempts.length), 7);
    assert.equal(buildSubmissions, 0);
    return {
      explicitApproval: true, followUpRequests: 1, cancelledDraftHeld: true, revertedBranchStillInvalidatesApproval: true,
      uncertainReceiptCheckedWithoutReplay: true, lateBackgroundDraftHeld: true, confirmedProject: attempt.projectId, buildSubmissions,
    };
  });
  await check(queuePage, "home-long-text-capture-export-and-remove", async () => {
    await queueContext.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await navigate(queuePage, "/?section=command", "command");
    const homeComposer = queuePage.getByTestId("home-command");
    await homeComposer.waitFor({ state: "visible" });
    await homeComposer.fill("");
    const source = "<script>fixture must stay text-only</script>\nPrompt 🚀\n" + "Preserve whitespace, Unicode 🧠, and fenced-code markers ``` exactly.\n".repeat(260);
    assert.ok(source.length > 8_000);
    const prevented = await homeComposer.evaluate((element, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    }, source);
    assert.equal(prevented, true, "A long paste must be captured before it enters the composer");
    assert.equal(await homeComposer.inputValue(), "", "The large paste must not remain duplicated in the composer");
    const actions = queuePage.getByTestId("staged-long-text-actions");
    await actions.waitFor({ state: "visible" });
    await actions.getByText(/Send includes the full text/).waitFor();

    const downloadPromise = queuePage.waitForEvent("download");
    await actions.getByRole("button", { name: "TXT", exact: true }).click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /^pasted-prompt-.*\.txt$/);
    const stream = await download.createReadStream();
    assert.ok(stream);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString("utf8"), source, "TXT export must preserve every source character");

    await actions.getByRole("button", { name: "Copy", exact: true }).click();
    assert.equal(await queuePage.evaluate(() => navigator.clipboard.readText()), source, "Copy must preserve the plain text exactly");
    await actions.getByRole("button", { name: "Code", exact: true }).click();
    const code = await queuePage.evaluate(() => navigator.clipboard.readText());
    assert.ok(code.startsWith("````text\n") && code.endsWith("\n````"), "Code export must use a safe fence longer than embedded triple backticks");
    assert.ok(code.includes(source));

    const popupPromise = queuePage.waitForEvent("popup");
    await actions.getByRole("button", { name: "PDF", exact: true }).click();
    const printPreview = await popupPromise;
    await printPreview.waitForLoadState("domcontentloaded");
    assert.equal(await printPreview.locator("pre").textContent(), source, "PDF print view must contain the complete original text");
    assert.equal(await printPreview.locator("script").count(), 0, "Pasted markup must not become executable HTML in the print view");
    await printPreview.close();

    await actions.getByRole("button", { name: "Remove", exact: true }).click();
    await actions.waitFor({ state: "detached" });
    assert.equal(await homeComposer.inputValue(), "", "Removing the staged file must not inject its contents back into the draft");
    return { threshold: 8_000, losslessUnicodeAndWhitespace: true, txtDownload: true, plainCopy: true, fencedCodeCopy: true, safePdfPrintView: true, removeWithoutDraftDuplication: true, externalCalls: 0 };
  });
  report.queueTransport = queueTransport.summary(); await queueContext.close();

  const providerContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  const providerModels = { gemini: "gemini-fixture-model", openrouter: "fixture/free-model:free" };
  const providerTransport = await installVisualFixture(providerContext, origin, "chat-interrupted", { providerModels, preserveOnReload: true });
  const requests = [];
  const providerPath = origin + "/?section=chat&chat=fixture-chat";
  let selectedRoute;
  await providerContext.route((url) => url.origin === origin && url.pathname === "/api/mind/turn", async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      return route.fulfill({ json: { operationId: `1760000000000-${crypto.randomUUID()}` } });
    }
    if (request.method() !== "POST") return route.abort("blockedbyclient");
    const { provider, requestedModel, freeOnly } = request.postDataJSON();
    requests.push({ provider, requestedModel, freeOnly });
    if (provider !== selectedRoute || requestedModel !== providerModels[selectedRoute] || (freeOnly === true) !== (provider === "openrouter")) {
      return route.fulfill({ status: 409, json: { ok: false, error: "The fixture received a different route than the selected provider." } });
    }
    const done = { text: `Synthetic ${provider} response`, provider, model: requestedModel, usage: null, usedIds: [], requestId: `fixture-${provider}-receipt` };
    return route.fulfill({ contentType: "text/event-stream", body: `event: done\ndata: ${JSON.stringify(done)}\n\n` });
  });
  const providerPage = await providerContext.newPage();
  await providerPage.goto(providerPath, { waitUntil: "domcontentloaded" });
  await providerPage.locator("#message-fixture-message").waitFor();
  for (const provider of Object.keys(providerModels)) {
    await check(providerPage, `selected-${provider}-immediate-send-and-reload`, async () => {
      selectedRoute = provider;
      const initialCount = requests.length;
      const controls = providerPage.getByRole("button", { name: "Open controls", exact: true });
      const composer = providerPage.locator("form.thread-composer");
      await providerPage.waitForFunction(() => Object.keys(localStorage).some((key) => key.endsWith(".amcos.failover.v1") && localStorage.getItem(key) === "none"));
      await composer.getByRole("textbox", { name: "Message", exact: true }).fill("Synthetic provider routing check");
      await controls.click();
      const menu = providerPage.getByTestId("controls-menu");
      const activeModelPicker = menu.getByTestId("active-model-picker");
      if (await activeModelPicker.getAttribute("aria-expanded") !== "true") await activeModelPicker.click();
      const providerGroup = menu.getByTestId(`provider-group-${provider}`);
      const choice = menu.getByTestId(`control-module-${provider}`);
      if (await providerGroup.count()) {
        const groupOpen = await providerGroup.evaluate(element => element.open);
        if (!groupOpen) await providerGroup.locator("summary").click();
        await choice.click();
      } else {
        await choice.click();
      }
      await composer.getByRole("button", { name: "Send", exact: true }).click();
      const reply = providerPage.locator("article.turn-assistant").filter({ hasText: `Synthetic ${provider} response` });
      await reply.waitFor();
      assert.match(await reply.innerText(), new RegExp(`${provider} · ${providerModels[provider]}`));
      assert.equal(requests.length, initialCount + 1);
      assert.deepEqual({ ...requests.at(-1), freeOnly: requests.at(-1).freeOnly === true }, { provider, requestedModel: providerModels[provider], freeOnly: provider === "openrouter" });
      await providerPage.screenshot({ path: resolve(output, `transition-${provider}-synthetic-receipt.png`) });
      await providerPage.reload({ waitUntil: "domcontentloaded" });
      await controls.click();
      const reopenedMenu = providerPage.getByTestId("controls-menu");
      const reopenedModelPicker = reopenedMenu.getByTestId("active-model-picker");
      if (await reopenedModelPicker.getAttribute("aria-expanded") !== "true") await reopenedModelPicker.click();
      const reopenedChoice = reopenedMenu.getByTestId(`control-module-${provider}`);
      await reopenedChoice.waitFor();
      const ariaChecked = await reopenedChoice.getAttribute("aria-checked");
      if (ariaChecked !== null) assert.equal(ariaChecked, "true");
      else assert.equal(await reopenedChoice.isChecked(), true);
      await providerPage.keyboard.press("Escape");
      await providerPage.getByTestId("controls-menu").waitFor({ state: "hidden" });
      assert.equal(requests.length, initialCount + 1);
      return { provider, model: providerModels[provider], paidFallbackEnabled: false, reloadSelection: true, inference: "mocked HTTP response" };
    });
    const menu = providerPage.getByTestId("controls-menu");
    if (await menu.isVisible()) {
      await providerPage.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
    }
  }
  report.providerTransport = providerTransport.summary();
  report.providerRequests = requests;
  await providerContext.close();

  const embedded = await browser.newContext({ viewport: { width: 1280, height: 840 }, serviceWorkers: "block", reducedMotion: "reduce" });
  await installVisualFixture(embedded, origin, "chat-interrupted", { preserveOnReload: true });
  let socialApprovals = 0;
  let socialReads = 0;
  let socialStatus = "running";
  let refused = false;
  const socialWrites = [];
  let socialConfig = { limits: { per_contact_daily: { US: 1, NG: 1 }, per_account_daily: 1 }, timing: { gap_min_seconds: 1, gap_max_seconds: 2 } };
  const socialData = new Map([
    ["/api/status", () => {
      socialReads++;
      return { state: socialStatus, sessions: [{ account_id: "demo-account", status: "running" }], ready: [], drafts: [], health: { disk_free_bytes: 8 * 1024 ** 3, cpu_percent: 24, ram_percent: 36, uptime_seconds: 500 }, abandoned_attempts: [] };
    }],
    ["/api/leads", () => ({ items: [{ id: "fixture-contact", display_name: "Fixture customer", latest_message: "Synthetic inquiry", campaign: "Fixture campaign", status: "reply_due", age_hours: 1, account_id: "demo-account", reply_supported: true, identity_quality: "verified", source: "tiktok" }] })],
    ["/api/drafts", () => ({ items: socialApprovals ? [] : [{ jeff_output: { draft_id: "fixture-draft" }, account_id: "demo-account", draft_text: "Synthetic review draft", contact_id: "fixture-contact", timestamp: "2026-11-28T12:00:00Z", action: "draft_pending" }] })],
    ["/api/connections", () => ({ host: { os: "fixture", id: "fixture-host" }, cloud: { status: "not_configured" }, vps: { status: "not_configured" }, sources: [], telegram: { configured: false } })],
    ["/api/config", request => {
      if (request.method() === "PUT") { socialConfig = request.postDataJSON().config; return { ok: true }; }
      return socialConfig;
    }],
    ...["/api/optouts", "/api/audit", "/api/captures"].map(path => [path, () => ({ items: [] })]),
    ["/api/drafts/approve", request => {
      assert.equal(request.postDataJSON().draft_id, "fixture-draft");
      socialApprovals++;
      return { status: "queued" };
    }],
    ["/api/control", request => {
      const { scope, action } = request.postDataJSON();
      assert.equal(scope, "global");
      socialStatus = { start: "running", pause: "paused", stop: "stopped" }[action];
      return { ok: true };
    }],
    ["/api/config/export", () => ({ config: JSON.stringify(socialConfig) })],
    ["/api/captures/screen", () => ({ status: "not_wired" })],
  ]);
  await embedded.route(url => url.origin === origin && socialData.has(url.pathname), route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.headers()["x-adrian-secret"] !== "fixture-social-secret" || refused) return route.fulfill({ status: 401, json: {} });
    if (request.method() !== "GET") socialWrites.push([request.method(), path]);
    return route.fulfill({ json: socialData.get(path)(request) });
  });
  let bridgeSwitches = 0;
  await embedded.route(url => url.origin === "http://127.0.0.1:8000", route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, x-gpt-bridge-secret" };
    if (path === "/v1/browser-models/select" && route.request().method() === "POST") {
      bridgeSwitches++;
      return route.fulfill({ headers, status: 409, json: { reason: "Fixture bridge denied this model." } });
    }
    const json = path === "/dashboard-data" ? { session: { logged_in: true }, health: { healthy: true } }
      : path === "/v1/browser-models" ? { current: "Model A", models: [{ name: "Model A", selected: true }, { name: "Model B" }] } : {};
    return route.fulfill({ headers, json });
  });
  const embeddedPage = await embedded.newPage();
  const embeddedChat = `${origin}/?section=chat&chat=fixture-chat`;
  const social = embeddedPage.getByTestId("adrian-social-workspace");
  await embeddedPage.goto(embeddedChat, { waitUntil: "domcontentloaded" });
  await embeddedPage.locator("#message-fixture-message").waitFor();
  await check(embeddedPage, "existing-trading-website-embedded-in-mind-os", async () => {
    let deskReads = 0;
    let snapshotReads = 0;
    const controlDesk = "https://fleet-control-desk.operation-beat-magnus.workers.dev/login";
    const snapshot = "https://fleet-paper-desk.operation-beat-magnus.workers.dev/";
    await embeddedPage.route(controlDesk, route => {
      deskReads++;
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Synthetic Trading website</title><h1>Synthetic existing Trading website</h1>" });
    });
    await embeddedPage.route(snapshot, route => {
      snapshotReads++;
      return route.fulfill({ contentType: "text/html", body: "<h1>Obsolete snapshot must not load</h1>" });
    });
    await embeddedPage.locator("#workspace-sidebar").getByRole("button", { name: "Trading", exact: true }).click();
    const desk = embeddedPage.locator('section[aria-labelledby="trading-desk-title"]');
    await desk.waitFor();
    const frame = desk.locator('iframe[title="Adrian Trading private paper control desk"]');
    await frame.waitFor();
    assert.equal(await frame.getAttribute("src"), controlDesk);
    await desk.getByRole("heading", { name: "Adrian Trading", exact: true }).waitFor();
    await embeddedPage.frameLocator('iframe[title="Adrian Trading private paper control desk"]').getByRole("heading", { name: "Synthetic existing Trading website" }).waitFor();
    assert.equal(await desk.getByRole("link", { name: "Open full Trading website" }).getAttribute("href"), controlDesk);
    assert.equal(deskReads, 1);
    assert.equal(snapshotReads, 0);
    return { existingWebsiteEmbedded: true, deskReads, obsoleteSnapshotReads: snapshotReads, paperOnly: true };
  });
  await navigate(embeddedPage, embeddedChat, "chat");
  await check(embeddedPage, "social-shared-workspace-entry-exit-and-resize", async () => {
    const message = embeddedPage.locator("form.thread-composer").getByRole("textbox", { name: "Message", exact: true });
    await message.fill("Synthetic Social return draft");
    await embeddedPage.getByTestId("nav-route-social").click();
    await social.getByText("Live platform connections are unverified.").waitFor();
    await social.getByRole("heading", { name: "Today", exact: true }).waitFor();
    assert.equal(await social.locator("iframe").count(), 0);
    assert.equal(await embeddedPage.getByTestId("nav-route-social").getAttribute("aria-current"), "page");
    const hostTheme = await embeddedPage.evaluate(() => ({ theme: document.documentElement.dataset.theme || "", stored: localStorage.getItem("amcos.theme.v1") }));
    const hostHash = new URL(embeddedPage.url()).hash;
    const hostButton = embeddedPage.getByRole("button", { name: "Collapse sidebar" });
    const hostButtonColor = await hostButton.evaluate(node => getComputedStyle(node).backgroundColor);
    await social.getByRole("link", { name: "Leads", exact: true }).click();
    await social.getByRole("heading", { name: "Leads", exact: true }).waitFor();
    await social.getByRole("button", { name: "Light appearance" }).click();
    assert.equal(new URL(embeddedPage.url()).hash, hostHash);
    assert.deepEqual(await embeddedPage.evaluate(() => ({ theme: document.documentElement.dataset.theme || "", stored: localStorage.getItem("amcos.theme.v1") })), hostTheme);
    assert.equal(await embeddedPage.evaluate(() => localStorage.getItem("adrian-social.theme.v1")), "light");
    assert.equal(await hostButton.evaluate(node => getComputedStyle(node).backgroundColor), hostButtonColor);
    assert.equal(await hostButton.isDisabled(), false);
    const divider = embeddedPage.getByRole("separator", { name: "Workspace sidebar width" });
    const before = Number(await divider.getAttribute("aria-valuenow"));
    const geometry = await divider.boundingBox();
    assert.ok(geometry && geometry.width >= 12);
    await embeddedPage.mouse.move(geometry.x + geometry.width / 2, geometry.y + geometry.height / 2);
    await embeddedPage.mouse.down();
    await embeddedPage.mouse.move(geometry.x + geometry.width / 2 + 32, geometry.y + geometry.height / 2);
    await embeddedPage.mouse.up();
    assert.equal(Number(await divider.getAttribute("aria-valuenow")), before + 32);
    await divider.press("ArrowLeft");
    assert.equal(Number(await divider.getAttribute("aria-valuenow")), before + 24);
    await embeddedPage.getByRole("button", { name: "Collapse sidebar" }).click();
    await divider.waitFor({ state: "hidden" });
    await embeddedPage.getByRole("button", { name: "Open sidebar" }).click();
    assert.equal(Number(await divider.getAttribute("aria-valuenow")), before + 24);
    const exit = social.getByRole("button", { name: "Back to workspace" });
    for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      await embeddedPage.setViewportSize(viewport);
      const box = await exit.boundingBox();
      assert.ok(box && box.height >= 44 && box.y + box.height <= viewport.height);
      const overflow = await social.evaluate(node => node.scrollWidth > node.clientWidth + 1);
      assert.equal(overflow, false);
      await embeddedPage.screenshot({ path: resolve(output, `transition-social-native-${viewport.width}.png`) });
    }
    await exit.press("Enter");
    await embeddedPage.locator("#message-fixture-message").waitFor();
    assert.equal(await message.inputValue(), "Synthetic Social return draft");
    await embeddedPage.setViewportSize({ width: 1280, height: 840 });
    await embeddedPage.reload({ waitUntil: "domcontentloaded" });
    await embeddedPage.locator("#message-fixture-message").waitFor();
    assert.equal(Number(await divider.getAttribute("aria-valuenow")), before + 24);
    return { integrated: true, sidebarDrag: 32, keyboardResize: true, widthKeptAfterCollapseAndReload: true, restoredDraft: true, portraitAndLandscape: true };
  });

  await embeddedPage.goto(`${origin}/social?workspace=${encodeURIComponent("?section=chat&chat=fixture-chat")}`, { waitUntil: "domcontentloaded" });
  await check(embeddedPage, "social-internal-queue-receipt", async () => {
    await social.getByRole("heading", { name: "Today", exact: true }).waitFor();
    assert.match(await social.getByRole("link", { name: "Back to workspace" }).getAttribute("href"), /[?&]chat=fixture-chat/);
    assert.equal(socialReads, 0);
    const hostHash = new URL(embeddedPage.url()).hash;
    await social.getByRole("link", { name: "Connections", exact: true }).click();
    await social.getByRole("heading", { name: "Your Social connections", exact: true }).waitFor();
    assert.equal(new URL(embeddedPage.url()).hash, hostHash);
    await social.getByText("Connection", { exact: true }).click();
    await social.getByLabel("Service URL").fill(origin);
    await social.getByLabel("Local secret").fill("fixture-social-secret");
    await social.getByRole("button", { name: "Save connection", exact: true }).click();
    await social.locator("#runtime-state").filter({ hasText: "Service running" }).waitFor();
    await social.getByRole("link", { name: /^Review/ }).click();
    await social.getByRole("heading", { name: "Pending replies", exact: true }).waitFor();
    await social.getByRole("button", { name: "Approve reply", exact: true }).click();
    await social.getByText("Reply queued. Waiting for delivery confirmation.", { exact: true }).waitFor();
    await social.getByRole("heading", { name: "All caught up", exact: true }).waitFor();
    assert.equal(socialApprovals, 1);
    await social.getByRole("link", { name: "Connections", exact: true }).click();
    await social.getByText("Service controls", { exact: true }).click();
    await social.getByRole("button", { name: "Pause", exact: true }).click();
    await social.locator("#runtime-state").filter({ hasText: "Service paused" }).waitFor();
    await social.getByRole("button", { name: "Stop", exact: true }).click();
    await social.locator("#runtime-state").filter({ hasText: "Service stopped" }).waitFor();
    await social.getByRole("button", { name: "Start", exact: true }).click();
    await social.locator("#runtime-state").filter({ hasText: "Service running" }).waitFor();
    await social.getByText("Limits & timing", { exact: true }).click();
    await social.getByLabel("US daily").fill("4");
    await social.getByRole("button", { name: "Apply ceilings" }).click();
    const ceilingDeadline = Date.now() + 5000;
    while (socialConfig.limits.per_contact_daily.US !== 4 && Date.now() < ceilingDeadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(socialConfig.limits.per_contact_daily.US, 4);
    await social.getByText("Records & backup", { exact: true }).click();
    await social.getByRole("button", { name: "Export", exact: true }).click();
    const exported = JSON.stringify(socialConfig);
    const exportDeadline = Date.now() + 5000;
    let exportedValue = "";
    while (exportedValue !== exported && Date.now() < exportDeadline) {
      exportedValue = await social.locator("#config-json").inputValue();
      if (exportedValue !== exported) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(exportedValue, exported);
    await social.getByRole("button", { name: "Screen capture" }).click();
    await social.getByText("This action is unavailable. Nothing was recorded.", { exact: true }).waitFor();
    refused = true;
    await social.getByRole("button", { name: "Refresh", exact: true }).click();
    await social.locator("#runtime-state").filter({ hasText: "Service unavailable" }).waitFor();
    const writesBeforeRefusedAction = socialWrites.length;
    const pause = social.getByRole("button", { name: "Pause", exact: true });
    if (!(await pause.isVisible())) await social.getByText("Service controls", { exact: true }).click();
    await social.getByRole("button", { name: "Pause", exact: true }).click();
    await social.getByText("Refresh your connection before changing this item.", { exact: true }).waitFor();
    assert.equal(socialWrites.length, writesBeforeRefusedAction);
    assert.equal(await social.locator("#link-state").textContent().then(text => text.includes("fixture-social-secret")), false);
    assert.equal(await embeddedPage.evaluate(() => Object.values(localStorage).some(value => value.includes("fixture-social-secret"))), false);
    return { queue: "fixture response", deliveryConfirmed: false, guardRetained: true, reads: socialReads, writes: socialWrites, hostHashPreserved: true, conflictingChangeDialog: "not in the mounted panel", persistedSecret: false, refusedActionDidNotSend: true };
  });

  await embeddedPage.goto(embeddedChat, { waitUntil: "domcontentloaded" });
  await embeddedPage.locator("#message-fixture-message").waitFor();
  await check(embeddedPage, "gpt-wrapper-host-entry-and-exit", async () => {
    const message = embeddedPage.locator("form.thread-composer").getByRole("textbox", { name: "Message", exact: true });
    await message.fill("Synthetic wrapper return draft");
    await embeddedPage.getByTestId("nav-route-gpt-wrapper").click();
    await embeddedPage.getByTitle("GPT wrapper", { exact: true }).waitFor();
    const exit = embeddedPage.getByRole("link", { name: "Back to workspace" });
    assert.match(await exit.getAttribute("href"), /[?&]chat=fixture-chat/);
    await exit.press("Enter");
    await embeddedPage.locator("#message-fixture-message").waitFor();
    assert.equal(await message.inputValue(), "Synthetic wrapper return draft");
    return { keyboardExit: true, restoredDraft: true };
  });
  await embeddedPage.goto(`${origin}/gpt-wrapper`, { waitUntil: "domcontentloaded" });
  await check(embeddedPage, "wrapper-internal-signed-in-status", async () => {
    const frame = embeddedPage.frameLocator('iframe[title="GPT wrapper"]');
    await frame.getByText("Browser signed in", { exact: true }).waitFor();
    return { signedIn: "fixture response", apiExecution: "unverified" };
  });
  await check(embeddedPage, "wrapper-refused-model-preserves-verified-selection", async () => {
    const frame = embeddedPage.frameLocator('iframe[title="GPT wrapper"]');
    await frame.locator('[data-panel="models-section"]').click();
    await frame.getByRole("button", { name: "See models" }).click();
    await frame.getByRole("button", { name: "Model B", exact: true }).click();
    await frame.getByText("Fixture bridge denied this model.", { exact: true }).waitFor();
    assert.equal(await frame.locator("#model-current").innerText(), "Current: Model A");
    assert.equal(bridgeSwitches, 1);
    return { refused: "Model B", verified: "Model A", selectionRequests: bridgeSwitches };
  });
  await embedded.close();

  const handoffContext = await browser.newContext({ viewport: { width: 1280, height: 840 }, serviceWorkers: "block" });
  const base = VISUAL_FIXTURES["chat-interrupted"].workspace();
  const originalBytes = "Synthetic binary original\u0000fixture";
  const originalHash = createHash("sha256").update(originalBytes).digest("hex");
  const handoffPixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const handoffThread = {
    ...base.chats[0], id: "handoff-chat", projectId: "handoff-project", notionWorkspaceId: "fixture-notion-space",
    messages: [
      { id: "reviewed-prompt", role: "user", content: "Fixture selected prompt", at },
      { id: "excluded-prompt", role: "user", content: "Fixture excluded prompt", at },
      { id: "reviewed-answer", role: "assistant", content: "Fixture selected answer", at, images: [{ name: "fixture-handoff.png", dataUrl: handoffPixel }] },
    ],
  };
  await installVisualFixture(handoffContext, origin, "chat-interrupted", { preserveOnReload: true,
    workspace: { ...base, chats: [handoffThread], projects: [{ id: "handoff-project", name: "Fixture project", description: "", createdAt: at }, { id: "other-project", name: "Other fixture project", description: "", createdAt: at }],
      recovery: [{ id: "fixture-notion-work", operationId: "fixture-notion-work", workspaceId: "fixture-notion-space", pageId: "fixture-notion-page", chatId: "handoff-chat", text: "Append synthetic note to Notion", message: "Synthetic uncertain acknowledgement", target: "notion", state: "open", action: "notion_operation", outcome: "uncertain", at }],
      files: [{ id: "reviewed-file", name: "handoff-notes.txt", text: "Fixture selected file bytes", bytes: 27, projectId: "handoff-project", createdAt: at },
        { id: "original-fixture", name: "fixture-original.bin", text: "", bytes: originalBytes.length, projectId: "handoff-project", createdAt: at, original: { blobId: `document_${originalHash}`, sha256: originalHash, bytes: originalBytes.length, mime: "application/octet-stream", name: "fixture-original.bin" } }] } });
  let automaticBuildRuns = 0;
  let runRequested = false;
  let observedBuildRequest;
  let dropPairedAcknowledgement = false;
  let pairedRequest;
  let pairedSubmissions = 0;
  let pairedReads = 0;
  let notionRecoveryCalls = 0;
  await handoffContext.route(url => url.origin === origin && url.pathname === "/api/mind/dispatch-policy" && url.searchParams.get("section") === "financial", route => {
    const owner = new URL(route.request().url()).searchParams.get("ownerId");
    assert.ok(owner === "dev-user" || owner === "fixture-owner");
    assert.equal(route.request().method(), "GET");
    return route.fulfill({ json: { ok: true, financial: { ledger: [
      { id: "fixture-cost", provider: "fixture-provider", model: "fixture-model", projectId: "handoff-project", actualMicros: 12000, costBasis: "provider_reported", state: "settled", updatedAt: at },
      { id: "other-fixture-cost", provider: "other-project-provider", model: "other-model", projectId: "other-project", actualMicros: 1020000, costBasis: "provider_reported", state: "settled", updatedAt: "2026-01-02T00:00:00.000Z" },
    ] } } });
  });
  await handoffContext.route(url => {
    if (url.origin !== origin || !url.pathname.startsWith("/_serverFn/")) return false;
    try { return /^notionCommand(?:_|$)/.test(JSON.parse(Buffer.from(url.pathname.split("/").at(-1), "base64url").toString("utf8")).export); }
    catch { return false; }
  }, route => {
    const payload = route.request().postData() || "";
    for (const value of ["recoverOnly", "fixture-notion-space", "fixture-notion-page", "fixture-notion-work"]) assert.ok(payload.includes(value));
    notionRecoveryCalls++;
    return route.fulfill({ json: { result: { ok: true, verified: true, verifiedBlockId: "fixture-notion-new-block", operationId: "fixture-notion-work", pages: [{ id: "fixture-notion-page" }], outcome: "verified" }, context: {} } });
  });
  await handoffContext.route(url => url.origin === origin && url.pathname === "/api/mind/pc/status", route => route.fulfill({ json: {
    ok: true, onlineAgentIds: dropPairedAcknowledgement ? ["fixture-paired"] : [], agents: [],
  } }));
  await handoffContext.route(url => url.origin === origin && url.pathname === "/api/mind/build/session", route => {
    if (dropPairedAcknowledgement) {
      if (route.request().method() === "POST") {
        pairedRequest = route.request().postDataJSON();
        pairedSubmissions++;
        return route.abort("failed");
      }
      const jobId = new URL(route.request().url()).searchParams.get("jobId");
      if (jobId === pairedRequest?.jobKey) {
        pairedReads++;
        return route.fulfill({ json: { ok: true, job: { id: jobId, status: "done", output: "Synthetic recovered paired output", error: "", createdAt: at, updatedAt: at }, receipt: { operationId: jobId }, events: [] } });
      }
    }
    if (route.request().method() === "POST") {
      if (!runRequested) automaticBuildRuns++;
      else {
        observedBuildRequest = route.request().postDataJSON();
        return route.fulfill({ json: { ok: true, executed: true, operationId: "fixture-build-receipt", verifiedBranch: "feature/fixture", output: "Synthetic completed Build output", outputComplete: true } });
      }
    }
    return route.fulfill({ status: 409, json: { ok: false, error: "No Build run in the handoff fixture." } });
  });
  let planningImages = [];
  await handoffContext.route(url => url.origin === origin && url.pathname === "/api/mind/turn", route => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: { operationId: `1760000000000-${crypto.randomUUID()}` } });
    if (request.method() !== "POST") return route.abort("blockedbyclient");
    planningImages = request.postDataJSON().images ?? [];
    const done = { text: "Synthetic image-aware plan", provider: "grok", model: "fixture-planning-model", usage: null, usedIds: [], requestId: "fixture-image-plan" };
    return route.fulfill({ contentType: "text/event-stream", body: `event: done\ndata: ${JSON.stringify(done)}\n\n` });
  });
  const handoffPage = await handoffContext.newPage();
  await handoffPage.goto(origin + "/?section=chat&chat=handoff-chat", { waitUntil: "domcontentloaded" });
  await handoffPage.locator("#message-reviewed-answer").waitFor();
  await check(handoffPage, "chat-selected-messages-and-files-to-work", async () => {
    const continueButton = handoffPage.getByRole("button", { name: "Continue in Work", exact: true });
    await handoffPage.locator('#message-reviewed-answer summary[aria-label="More"]').click();
    await continueButton.click();
    const dialog = handoffPage.getByRole("dialog", { name: "Continue in Work" });
    await dialog.getByRole("checkbox", { name: /Fixture selected prompt/ }).check();
    await dialog.getByRole("checkbox", { name: "handoff-notes.txt" }).check();
    await handoffPage.screenshot({ path: resolve(output, "transition-work-selection-review.png") });
    await dialog.getByRole("button", { name: "Review in Work" }).click();
    const review = handoffPage.getByText("Review task from Chat", { exact: true });
    await review.waitFor();
    await handoffPage.reload({ waitUntil: "domcontentloaded" });
    await review.click();
    await handoffPage.getByText("2 selected messages · 1 selected file").waitFor();
    await handoffPage.getByRole("button", { name: "Use this task" }).click();
    const task = handoffPage.getByRole("textbox", { name: "Coding task", exact: true });
    assert.match(await task.inputValue(), /Fixture selected prompt[\s\S]*Fixture selected answer[\s\S]*Fixture selected file bytes/);
    assert.doesNotMatch(await task.inputValue(), /Fixture excluded prompt/);
    await handoffPage.screenshot({ path: resolve(output, "transition-work-accepted-draft.png") });
    await handoffPage.reload({ waitUntil: "domcontentloaded" });
    await handoffPage.getByRole("button", { name: "Open source conversation" }).click();
    await handoffPage.locator("#message-reviewed-answer").waitFor();
    await handoffPage.locator("#message-excluded-prompt").waitFor();
    assert.equal(automaticBuildRuns, 0);
    return { selectedMessages: 2, selectedFiles: 1, pendingAndAcceptedDraftRecoverable: true, originalPreserved: true, automaticBuildRuns };
  });
  await check(handoffPage, "work-project-recovery-and-result-handback", async () => {
    await navigate(handoffPage, "/?section=build&workProject=handoff-project", "build");
    const project = handoffPage.getByRole("combobox", { name: "Work project", exact: true });
    const task = handoffPage.getByRole("textbox", { name: "Coding task", exact: true });
    const branch = handoffPage.getByRole("textbox", { name: "Target Git branch", exact: true });
    await project.waitFor();
    assert.equal(await project.inputValue(), "handoff-project");
    assert.match(await task.inputValue(), /Fixture selected prompt/);
    await branch.fill("feature/fixture");
    await project.selectOption("other-project");
    await handoffPage.waitForURL(/workProject=other-project/);
    await task.fill("A different project's task");
    await branch.fill("other-branch");
    await project.selectOption("handoff-project");
    await handoffPage.waitForURL(/workProject=handoff-project/);
    await handoffPage.reload({ waitUntil: "domcontentloaded" });
    await handoffPage.getByRole("button", { name: "Open source conversation" }).waitFor();
    assert.equal(await branch.inputValue(), "feature/fixture");
    assert.doesNotMatch(await task.inputValue(), /different project/);
    runRequested = true;
    await handoffPage.getByRole("button", { name: "Review build", exact: true }).click();
    const returnButton = handoffPage.getByRole("button", { name: "Return result to source chat" });
    await returnButton.waitFor();
    assert.equal(observedBuildRequest.projectId, "handoff-project");
    assert.equal(observedBuildRequest.expectedBranch, "feature/fixture");
    assert.equal(automaticBuildRuns, 0);
    await handoffPage.screenshot({ path: resolve(output, "transition-work-completed-run.png") });
    await returnButton.click();
    await handoffPage.locator("#message-reviewed-answer").waitFor();
    const link = handoffPage.getByRole("link", { name: "Open Build run", exact: true });
    const href = await link.getAttribute("href");
    assert.match(href, /workProject=handoff-project/);
    await link.click();
    await handoffPage.getByRole("heading", { name: "Build run receipt" }).waitFor();
    await handoffPage.getByText(/Synthetic completed Build output/).waitFor();
    await handoffPage.reload({ waitUntil: "domcontentloaded" });
    await handoffPage.getByText(/Synthetic completed Build output/).waitFor();
    await handoffPage.screenshot({ path: resolve(output, "transition-work-saved-run-link.png") });
    await handoffPage.goto(origin + href.replace("handoff-project", "other-project"), { waitUntil: "domcontentloaded" });
    await handoffPage.getByText(/This receipt is unavailable for the current account, project, or browser/).waitFor();
    await handoffPage.getByRole("button", { name: "Back to Work draft" }).click();
    await task.waitFor();
    assert.equal(await task.inputValue(), "A different project's task");
    assert.equal(await branch.inputValue(), "other-branch");
    return { separateProjectDrafts: true, branchRestored: true, originalSource: "handoff-chat", savedRunReopened: true, crossProjectLinkRefused: true, execution: "synthetic request and response" };
  });
  await check(handoffPage, "control-center-work-cost-and-notion-recovery", async () => {
    await navigate(handoffPage, "/?section=build&workProject=handoff-project", "build");
    await handoffPage.getByRole("textbox", { name: "Target Git branch" }).waitFor();
    await handoffPage.getByRole("button", { name: "Go to Control Center", exact: true }).click();
    const center = handoffPage.getByRole("region", { name: "Control Center" });
    await center.getByText("feature/fixture", { exact: true }).waitFor();
    await center.getByText(/verified checkout feature\/fixture/).waitFor();
    await center.getByText(/fixture-provider.*Actual \$0\.012/).waitFor();
    assert.equal(await center.getByText(/other-project-provider/).count(), 0);
    await center.getByText("Page · fixture-notion-page", { exact: true }).waitFor();
    await handoffPage.screenshot({ path: resolve(output, "transition-control-center-exact-recovery.png") });
    await center.getByRole("button", { name: "Check saved Notion write" }).click();
    await center.getByText("Verified the saved write on the original Notion page. Block fixture-notion-new-block.").waitFor();
    assert.equal(notionRecoveryCalls, 1);
    await center.getByRole("button", { name: "Return to workspace" }).click();
    await handoffPage.getByRole("textbox", { name: "Target Git branch" }).waitFor();
    return { scopedCostReceipt: true, selectedAndVerifiedBranches: true, exactNotionChecks: notionRecoveryCalls, liveOperations: 0 };
  });
  await check(handoffPage, "work-reviewed-media-and-originals", async () => {
    await navigate(handoffPage, "/?section=chat&chat=handoff-chat", "chat");
    await handoffPage.locator('#message-reviewed-answer summary[aria-label="More"]').click();
    await handoffPage.getByRole("button", { name: "Continue in Work", exact: true }).click();
    const dialog = handoffPage.getByRole("dialog", { name: "Continue in Work" });
    await dialog.getByRole("checkbox", { name: /Fixture selected answer/ }).uncheck();
    await dialog.getByRole("checkbox", { name: "fixture-handoff.png" }).check();
    await dialog.getByRole("checkbox", { name: /fixture-original.bin/ }).check();
    await dialog.getByRole("button", { name: "Review in Work" }).click();
    await handoffPage.getByText("Review task from Chat", { exact: true }).click();
    await handoffPage.getByRole("button", { name: "Add to current task" }).click();
    await handoffPage.reload({ waitUntil: "domcontentloaded" });
    await handoffPage.getByRole("group", { name: "Carried from Chat" }).waitFor();
    await handoffPage.evaluate(({ bytes, id }) => new Promise((resolve, reject) => {
      const draft = Object.keys(sessionStorage).find(key => key.startsWith("amcos.work-project.v1.") && key.endsWith('.editor') && key.includes('"handoff-project"'));
      const owner = JSON.parse(sessionStorage.getItem(draft)).owner;
      if (owner !== "dev-user" && owner !== "fixture-owner") return reject(Error("Unexpected synthetic owner"));
      const request = indexedDB.open(`amcos.documents.v1.owner.${encodeURIComponent(owner)}`, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("originals");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("originals", "readwrite");
        tx.objectStore("originals").put(new Blob([bytes], { type: "application/octet-stream" }), id);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    }), { bytes: originalBytes, id: `document_${originalHash}` });
    const downloading = handoffPage.waitForEvent("download");
    await handoffPage.getByRole("button", { name: "Download fixture-original.bin" }).click();
    const download = await downloading;
    assert.equal(download.suggestedFilename(), "fixture-original.bin");
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), originalBytes);
    const confirmedRuns = observedBuildRequest?.operationId;
    await handoffPage.getByRole("button", { name: "Review build", exact: true }).click();
    await handoffPage.getByText(/Use Plan with Grok to review these images/).waitFor();
    assert.equal(observedBuildRequest?.operationId, confirmedRuns);
    await handoffPage.getByRole("button", { name: "Plan with Grok", exact: true }).click();
    await handoffPage.getByText("Synthetic image-aware plan", { exact: true }).waitFor();
    assert.equal(planningImages.length, 1);
    assert.equal(planningImages[0].dataUrl, handoffPixel);
    const viewport = handoffPage.viewportSize();
    const form = handoffPage.locator(".build-task-and-reply form");
    const reply = handoffPage.getByRole("region", { name: "Build reply" });
    await handoffPage.setViewportSize({ width: 1600, height: 960 });
    const desktop = await form.boundingBox(), wide = await reply.boundingBox();
    assert.ok(wide.x >= desktop.x + desktop.width - 1 && wide.width > desktop.width);
    await reply.scrollIntoViewIfNeeded();
    await handoffPage.screenshot({ path: resolve(output, "build-reply-desktop.png") });
    await handoffPage.setViewportSize({ width: 390, height: 844 });
    const narrow = await form.boundingBox(), stacked = await reply.boundingBox();
    assert.ok(stacked.y >= narrow.y + narrow.height - 1 && stacked.width <= 390);
    await reply.scrollIntoViewIfNeeded();
    await handoffPage.screenshot({ path: resolve(output, "build-reply-mobile.png") });
    await handoffPage.setViewportSize(viewport);
    return { binaryBytesMatched: true, selectedImagesReachedPlanningFixture: planningImages.length, textOnlyExecutionRefusedAttachedImages: true };
  });
  await check(handoffPage, "work-paired-lost-acknowledgement-recovery", async () => {
    dropPairedAcknowledgement = true;
    await handoffPage.reload({ waitUntil: "domcontentloaded" });
    await handoffPage.getByRole("region", { name: "Build reply" }).getByText("Synthetic image-aware plan", { exact: true }).waitFor();
    await handoffPage.getByRole("button", { name: "Remove image fixture-handoff.png" }).click();
    await handoffPage.getByRole("textbox", { name: "Target Git branch" }).fill("");
    await handoffPage.getByRole("navigation", { name: "Build sections" }).getByRole("button", { name: "Actions", exact: true }).click();
    await handoffPage.getByText("Ready to queue", { exact: true }).waitFor();
    await handoffPage.getByRole("navigation", { name: "Build sections" }).getByRole("button", { name: "Task", exact: true }).click();
    await handoffPage.getByRole("button", { name: "Review build", exact: true }).click();
    await handoffPage.getByText(/Build could not verify the outcome/).waitFor();
    await handoffPage.getByRole("button", { name: "Open latest Build run" }).click();
    await handoffPage.getByText("Synthetic recovered paired output", { exact: true }).waitFor();
    const returnButton = handoffPage.getByRole("button", { name: "Return result to source chat" });
    await returnButton.waitFor();
    assert.equal(pairedRequest.agentId, "fixture-paired");
    assert.equal(pairedRequest.projectId, "handoff-project");
    assert.equal(pairedSubmissions, 1);
    assert.ok(pairedReads >= 1);
    return { pairedSubmissions, pairedReads, exactJob: pairedRequest.jobKey, automaticRetry: false, fixture: true };
  });
  // Provider settings get an independent browser context. The Work handoff tests
  // intentionally mutate and reload workspace state; reusing that context here
  // allowed those unrelated transitions to poison the settings hydration path.
  const providerSettingsContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: "block" });
  await installVisualFixture(providerSettingsContext, origin, "chat-interrupted", { preserveOnReload: true, workspace: base });
  const providerSettingsPage = await providerSettingsContext.newPage();
  const providerErrors = [];
  observations["provider-capability-inventory"] = { browserErrors: providerErrors };
  providerSettingsPage.on("pageerror", error => providerErrors.push(error.message));
  providerSettingsPage.on("console", message => { if (message.type() === "error") providerErrors.push(message.text().slice(0, 500)); });
  startupPage = providerSettingsPage;
  await check(providerSettingsPage, "provider-capability-inventory", async () => {
    await providerSettingsPage.goto(origin + "/?section=settings&pane=connections", { waitUntil: "domcontentloaded" });
    await providerSettingsPage.locator('#mind-workspace[data-workspace-ready="true"][data-view="settings"]').waitFor();
    await providerSettingsPage.locator("#settings-connections").waitFor({ state: "visible" });
    const inventory = providerSettingsPage.getByRole("region", { name: "Provider capabilities", exact: true });
    const xai = inventory.locator("details").filter({ hasText: "xAI" }).first();
    const gemini = inventory.locator("details").filter({ hasText: "Gemini" }).first();
    const xaiSummary = xai.locator("summary");
    await xaiSummary.waitFor({ state: "visible" });
    await xaiSummary.scrollIntoViewIfNeeded();
    await xaiSummary.focus();
    await providerSettingsPage.keyboard.press("Enter");
    await xai.getByText("Realtime audio", { exact: true }).waitFor();
    const geminiSummary = gemini.locator("summary");
    await geminiSummary.waitFor({ state: "visible" });
    await geminiSummary.scrollIntoViewIfNeeded();
    await geminiSummary.focus();
    await providerSettingsPage.keyboard.press("Enter");
    await gemini.getByText("No confirmed answer receipt for this model.", { exact: true }).waitFor();
    assert.match(await gemini.locator("summary").innerText(), /Unavailable for Chat/);
    return { accountAvailabilitySeparateFromCapability: true, liveProviderCalls: 0, isolatedContext: true, browserErrors: providerErrors };
  });
  await providerSettingsContext.close();
  await check(handoffPage, "workspace-tool-pins-and-keyboard-focus", async () => {
    // This transition follows several embedded-workspace journeys. Return to the
    // canonical desktop home and reopen a collapsed rail before keyboard testing.
    await handoffPage.setViewportSize({ width: 1440, height: 1000 });
    // Reinitialize the workspace shell after the settings journey; shortcuts live
    // inside that shell and should be tested after hydration, not against stale route state.
    await handoffPage.goto(origin + "/?section=command", { waitUntil: "domcontentloaded" });
    await handoffPage.locator('#mind-workspace[data-workspace-ready="true"][data-view="command"]').waitFor();
    const rail = handoffPage.getByRole("navigation", { name: "Workspace shortcuts" });
    const customize = rail.getByRole("button", { name: "Customize shortcuts" });
    await customize.waitFor({ state: "visible" });
    const dialog = handoffPage.getByRole("dialog", { name: "Customize shortcuts" });
    await customize.focus();
    await handoffPage.keyboard.press("Enter");
    await dialog.getByRole("checkbox", { name: "Tools", exact: true }).check();
    await handoffPage.keyboard.press("Escape");
    assert.equal(await rail.getByRole("button", { name: "Go to Tools" }).count(), 0);
    assert.equal(await customize.evaluate(button => button === document.activeElement), true);
    await customize.press("Enter");
    await dialog.getByRole("checkbox", { name: "Tools", exact: true }).check();
    await dialog.getByRole("checkbox", { name: "Dashboard", exact: true }).uncheck();
    await dialog.getByRole("button", { name: "Save shortcuts" }).press("Enter");
    await handoffPage.reload({ waitUntil: "domcontentloaded" });
    await rail.getByRole("button", { name: "Go to Tools" }).waitFor();
    assert.equal(await rail.getByRole("button", { name: "Go to Dashboard" }).count(), 0);
    await rail.getByRole("button", { name: "Go to Tools" }).press("Enter");
    await handoffPage.locator('#mind-workspace[data-view="tools"]').waitFor();
    return { toggledPinsRetained: true, escapeRestoredFocus: true, canceledChangesDiscarded: true };
  });
  await handoffContext.close();

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, serviceWorkers: "block" });
  const mobileTransport = await installVisualFixture(mobile, origin, "chat-interrupted", { workspace, preserveOnReload: true });
  // A seeded message exists only after client hydration; the SSR home alone is not an interaction-ready signal.
  const phone = await mobile.newPage(); await phone.goto(origin + "/?section=chat&chat=long-a", { waitUntil: "domcontentloaded" }); await phone.locator(lastLongMessage).waitFor();
  await check(phone, "mobile-keyboard-viewport-and-draft", async () => {
    const composer = phone.locator("form.thread-composer");
    const message = composer.getByRole("textbox", { name: "Message", exact: true });
    const draft = "Synthetic keyboard draft";
    await message.fill(draft);
    const normalHeight = await phone.evaluate(() => Math.round(window.visualViewport.height));
    const keyboardHeight = normalHeight - 300;
    try {
      // Shrink only the visible viewport, as an overlay keyboard does.
      await phone.evaluate((height) => {
        const viewport = window.visualViewport;
        Object.defineProperty(viewport, "height", { configurable: true, value: height });
        viewport.dispatchEvent(new Event("resize"));
      }, keyboardHeight);
      await phone.waitForFunction((height) => {
        const pane = document.querySelector(".transcript-pane");
        const composer = document.querySelector("form.thread-composer");
        if (!pane || !composer) return false;
        const bounds = composer.getBoundingClientRect();
        return parseFloat(document.documentElement.style.getPropertyValue("--mind-visible-height")) === height
          && pane.clientHeight > 48
          && pane.getBoundingClientRect().bottom <= bounds.top + 1
          && bounds.bottom >= height - 24 && bounds.bottom <= height + 1
          && pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 2;
      }, keyboardHeight);
      assert.equal(await message.evaluate((node) => document.activeElement === node), true);
      assert.equal(await message.inputValue(), draft);
      await phone.screenshot({ path: resolve(output, "transition-mobile-keyboard-open.png"), fullPage: false, clip: { x: 0, y: 0, width: 390, height: keyboardHeight } });
    } finally {
      await phone.evaluate(() => {
        const viewport = window.visualViewport;
        delete viewport.height;
        viewport.dispatchEvent(new Event("resize"));
      });
    }
    await phone.waitForFunction((height) => {
      const pane = document.querySelector(".transcript-pane");
      return parseFloat(document.documentElement.style.getPropertyValue("--mind-visible-height")) === height
        && pane && pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 2;
    }, normalHeight);
    assert.equal(await message.inputValue(), draft);
    const queueButton = await composer.getByRole("button", { name: "Queue", exact: true }).boundingBox();
    const sendButton = await composer.getByRole("button", { name: "Send", exact: true }).boundingBox();
    assert.ok(queueButton && sendButton && Math.abs(queueButton.y - sendButton.y) <= 3, "Queue and Send share the 390px composer row");
    return { normalHeight, keyboardHeight, input: "synthetic visual viewport resize", retainedDraftAndFocus: true, queueAndSendShareRow: true };
  });
  await navigate(phone, "/?section=command", "command"); await phone.locator("#command-home").waitFor();
  await check(phone, "mobile-drawer-current-focus", async () => {
    const open = phone.getByRole("button", { name: "Open menu", exact: true }); await open.click();
    observations["mobile-drawer-current-focus"] = { afterClick: await observedState(phone) };
    const drawer = phone.getByRole("dialog", { name: "Workspace navigation" }); await drawer.waitFor();
    await drawer.getByRole("button", { name: "Projects", exact: true }).click();
    await phone.locator('#mind-workspace[data-view="projects"]').waitFor();
    const primary = phone.locator('nav[aria-label="Primary"]');
    const primaryVisible = await primary.isVisible();
    if (primaryVisible) assert.equal(await primary.getByRole("button", { name: "Projects", exact: true }).getAttribute("aria-current"), "page");
    await open.click(); assert.equal(await drawer.getByRole("button", { name: "Projects", exact: true }).getAttribute("aria-current"), "page");
    await phone.keyboard.press("Shift+Tab");
    assert.equal(await drawer.evaluate((node) => node.contains(document.activeElement)), true);
    await phone.keyboard.press("Tab");
    assert.equal(await drawer.getByRole("button", { name: "Close menu", exact: true }).evaluate((node) => document.activeElement === node), true);
    await drawer.evaluate(async (node) => { await Promise.all(node.getAnimations().filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().iterations)).map((animation) => animation.finished.catch(() => {}))); });
    await phone.screenshot({ path: resolve(output, "transition-mobile-drawer-open.png"), fullPage: false });
    await phone.keyboard.press("Escape"); await drawer.waitFor({ state: "hidden" });
    assert.equal(await open.evaluate((node) => document.activeElement === node), true);
    return { currentRoute: "projects", visibleDrawerCurrentState: "page", focusTrap: true, escapeRestoredFocus: true, primaryVisible, primaryExplanation: primaryVisible ? "Current page checked on both visible navigation surfaces" : "Existing mobile shell CSS hides the legacy bottom navigation; current page checked on the visible drawer" };
  });
  await check(phone, "theme-light-dark", async () => {
    await navigate(phone, "/?section=settings&pane=general", "settings");
    for (const theme of ["light", "dark"]) {
      await phone.getByRole("button", { name: new RegExp(`^(?:✓ )?${theme === "light" ? "Light" : "Dark"}$`) }).click();
      await phone.waitForFunction((expected) => document.documentElement.dataset.theme === expected, theme);
      assert.equal(await phone.evaluate(() => localStorage.getItem("amcos.theme.v1")), theme);
      await waitForVisualSettled(phone);
      await phone.screenshot({ path: resolve(output, `transition-mobile-${theme}.png`), fullPage: false });
    }
    return { themes: ["light", "dark"], savedLocally: true };
  });
  await check(phone, "settings-preset-and-shortcut-recovery", async () => {
    const preset = phone.getByLabel("Theme preset");
    await preset.selectOption("paper");
    assert.equal(await preset.inputValue(), "paper");
    await phone.getByRole("button", { name: "Apply appearance" }).click();
    await phone.reload();
    await preset.waitFor();
    await phone.waitForFunction(() => document.documentElement.style.getPropertyValue("--color-accent") === "#7c3b24");
    assert.equal(await preset.inputValue(), "paper");
    await phone.getByRole("button", { name: "Restore default colors" }).click();
    assert.equal(await preset.inputValue(), "device");
    await preset.selectOption("ocean");
    await phone.getByRole("button", { name: "Restore default colors" }).click();
    assert.equal(await preset.inputValue(), "device");
    const colors = phone.getByRole("region", { name: "Theme colors and fonts" });
    await colors.locator("summary").click();
    await colors.getByLabel("Font", { exact: true }).selectOption("Monospace");
    assert.equal(await colors.getByRole("status").textContent(), "");
    assert.equal(await preset.inputValue(), "custom");
    const send = phone.getByLabel("Send message key");
    await send.selectOption("modified");
    await phone.getByRole("button", { name: "Keep current shortcut" }).click();
    assert.equal(await send.inputValue(), "enter");
    await send.selectOption("modified");
    await phone.getByRole("button", { name: "Move shortcut" }).click();
    assert.equal(await send.inputValue(), "modified");
    return { savedPreset: "Reading room", shortcutConflict: "cancel and confirm" };
  });
  await check(phone, "page-reading-position", async () => {
    await navigate(phone, "/?section=settings&pane=data", "settings");
    await phone.getByRole("heading", { name: "Data and retention", exact: true }).waitFor();
    const scroller = phone.locator('main.main-stage > div.min-h-0.flex-1');
    await scroller.hover(); await phone.mouse.wheel(0, 1600);
    await phone.waitForFunction(() => document.querySelector('main.main-stage > div.min-h-0.flex-1')?.scrollTop > 300, undefined, { timeout: 5000 });
    await phone.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const before = await scroller.evaluate((node) => node.scrollTop);
    observations["page-reading-position"] = { expectedTop: before, before: await observedState(phone) };
    await navigate(phone, "/?section=projects", "projects");
    observations["page-reading-position"].shortPage = await observedState(phone);
    await navigate(phone, "/?section=settings&pane=data", "settings");
    await phone.getByRole("heading", { name: "Data and retention", exact: true }).waitFor();
    await phone.waitForFunction((expected) => Math.abs(document.querySelector('main.main-stage > div.min-h-0.flex-1').scrollTop - expected) < 3, before, { timeout: 5000 });
    return { longPage: "Settings Data", shorterPage: "Projects", restoredScrollTop: before, input: "real mouse wheel" };
  });
  await check(phone, "mobile-drawer-reduce-and-resize", async () => {
    try {
      await phone.emulateMedia({ reducedMotion: "reduce" });
      await phone.getByRole("button", { name: "Open menu", exact: true }).click();
      const drawer = phone.getByRole("dialog", { name: "Workspace navigation" }); await drawer.waitFor();
      const animation = await drawer.evaluate((node) => ({ name: getComputedStyle(node).animationName, duration: getComputedStyle(node).animationDuration }));
      assert.equal(animation.name, "none");
      await phone.setViewportSize({ width: 1000, height: 844 });
      await phone.waitForFunction(() => !document.querySelector("aside.nav-drawer-open"), undefined, { timeout: 5000 });
      const focus = await phone.evaluate(() => ({ inRail: Boolean(document.activeElement?.closest("aside.rail")), visible: Boolean(document.activeElement?.getClientRects().length), activeElement: document.activeElement?.outerHTML.slice(0, 500), bodyOverflow: document.body.style.overflow, modal: document.querySelector("aside.rail")?.getAttribute("aria-modal") }));
      observations["mobile-drawer-reduce-and-resize"] = { animation, desktopFocus: focus };
      assert.equal(focus.visible, true); assert.notEqual(focus.bodyOverflow, "hidden"); assert.equal(focus.modal, null);
      return { reducedMotionAnimation: animation, desktopBreakpointClosedModal: true, visibleFocus: true, focusLocation: focus.inRail ? "sidebar" : "still-visible menu trigger", bodyScrollUnlocked: true };
    } finally { await phone.setViewportSize({ width: 390, height: 844 }); await phone.emulateMedia({ reducedMotion: "no-preference" }); }
  });
  await check(phone, "lazy-build-and-voice", async () => {
    await navigate(phone, "/?section=build", "build"); await phone.getByRole("navigation", { name: "Build sections" }).waitFor();
    await navigate(phone, "/?section=voice", "voice"); await phone.getByRole("heading", { name: "Voice Cloning Studio", exact: true }).waitFor();
    return { buildModule: "rendered", voiceStudioModule: "rendered", providerOperations: "all intercepted; none invoked" };
  });
  report.mobileTransport = mobileTransport.summary(); await mobile.close();

  const fleetContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  const fleetTransport = await installVisualFixture(fleetContext, origin, "chat-interrupted");
  let fleetHealth = "healthy";
  await fleetContext.route((url) => url.origin === origin && url.pathname === "/api/mind/dashboard/status", (route) => route.fulfill({
    json: { ok: true, generatedAt: new Date().toISOString(),
      bots: [{ id: "dashboard", name: "Synthetic fleet lane", health: fleetHealth, lock: null, branch: null, lastActivityAt: null, commits: [], notes: "", reason: "Synthetic development status" }],
      commits: [], projects: null, constellations: [], constellationEdges: [], notionGraph: { available: false, pages: [], edges: [], botPageMap: {} },
      sources: { gitOk: false, locksOk: false, commitsSource: "none" }, spend: { available: false } },
  }));
  const fleetPath = origin + "/?section=dashboard";
  const fleetPage = await fleetContext.newPage();
  startupPage = fleetPage;
  await fleetPage.clock.install();
  await fleetPage.goto(fleetPath, { waitUntil: "domcontentloaded" });
  await check(fleetPage, "fleet-list-filtered-selection", async () => {
    const nexus = fleetPage.getByTestId("command-nexus");
    await nexus.waitFor();
    await nexus.getByRole("button", { name:"List mode", exact:true }).click();
    await nexus.getByTestId("nexus-enter-infrastructure").click();
    const record = nexus.getByTestId("nexus-enter-lane:dashboard");
    await record.waitFor();
    await record.press("Enter");
    const title = nexus.getByRole("heading", { name:"Synthetic fleet lane World",exact:true });
    await title.waitFor();
    await fleetPage.waitForFunction(()=>document.activeElement?.textContent?.trim()==="Synthetic fleet lane World");
    fleetHealth="blocked";
    await fleetPage.clock.fastForward(21000);
    await nexus.getByText("Needs attention · Last record time Not recorded",{exact:true}).waitFor();
    await fleetPage.screenshot({path:resolve(output,"transition-fleet-filter-explanation.png")});
    await nexus.getByTestId("nexus-back").press("Enter");
    await nexus.getByRole("heading",{name:"Infrastructure World",exact:true}).waitFor();
    await nexus.getByTestId("nexus-back").press("Enter");
    await nexus.getByRole("heading",{name:"Command Nexus",exact:true}).waitFor();
    assert.equal(await nexus.locator("canvas").count(),0);
    return {statusChange:"healthy to blocked",selectedRecordRetained:true,listIsExplicit:true,detailFocusAndReturn:true,transport:"synthetic snapshot"};
  });
  report.fleetTransport = fleetTransport.summary(); await fleetContext.close();

  // Capture the actual WebGL canvas as well as its keyboard-accessible list.
  // This isolated software-WebGL browser exercises the production UI with
  // deliberately synthetic, read-only development records, never a live account.
  const nexusBrowser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined,
    headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  try {
    for (const device of [{name:"desktop",width:1440,height:900,touch:false},{name:"mobile",width:390,height:844,touch:true}]) {
      const capture = await nexusBrowser.newContext({viewport:{width:device.width,height:device.height},isMobile:device.touch,hasTouch:device.touch,deviceScaleFactor:1,serviceWorkers:"block"});
      await installVisualFixture(capture, origin, "chat-interrupted");
      const sample = [
        {id:"dashboard",name:"Dashboard lane",health:"healthy"},
        {id:"grok-build",name:"Build lane",health:"idle"},
        {id:"voice-integration",name:"Voice lane",health:"stalled"},
        {id:"mcp-integration",name:"Integration lane",health:"healthy"},
        {id:"merge-gate",name:"Release lane",health:"blocked"}
      ].map(row=>({...row,lock:null,branch:null,lastActivityAt:null,commits:[],notes:"",reason:"Synthetic development fixture"}));
      await capture.route((url)=>url.origin===origin&&url.pathname==="/api/mind/dashboard/status",(route)=>route.fulfill({json:{
        ok:true,generatedAt:new Date().toISOString(),bots:sample,commits:[],projects:null,constellations:[],constellationEdges:[
          {from:"dashboard",to:"grok-build"},{from:"dashboard",to:"voice-integration"},{from:"dashboard",to:"mcp-integration"},{from:"dashboard",to:"merge-gate"}
        ],notionGraph:{available:false,pages:[],edges:[],botPageMap:{}},sources:{gitOk:false,locksOk:false,commitsSource:"none"},spend:{available:false}
      }}));
      const shot=await capture.newPage();
      try {
        await shot.goto(fleetPath,{waitUntil:"domcontentloaded"});
        await check(shot,"nexus-3d-"+device.name,async()=>{
          const nexus=shot.getByTestId("command-nexus");
          await nexus.waitFor({timeout:30000});
          const scene=nexus.locator(".nexus-scene");
          const canvas=scene.locator("canvas").first();
          await canvas.waitFor({state:"visible",timeout:30000});
          await shot.waitForFunction(()=>{const b=document.querySelector('[aria-label="Zoom in"]');return b&&!b.disabled;},undefined,{timeout:30000});
          await shot.waitForTimeout(1300);
          // Capture unmodified actual viewport and the real rendered 3D scene.
          await shot.screenshot({path:resolve(output,"nexus-"+device.name+"-initial-viewport.png")});
          assert.equal(await scene.getAttribute("data-nexus-state"),"ready");
          assert.ok(await nexus.getByRole("heading",{name:"Command Nexus",exact:true}).isVisible());
          // Every graph-world button is a real projected hit target in the 3D renderer.
          const spatial=scene.getByTestId("nexus-spatial-node-agents");
          await spatial.waitFor({state:"visible",timeout:10000});
          if(device.touch){
            assert.ok(await scene.getByRole("button",{name:"Next scene page",exact:true}).isVisible());
            await scene.getByRole("button",{name:"Next scene page",exact:true}).tap();
            await scene.getByTestId("nexus-spatial-node-models").waitFor({state:"visible",timeout:10000});
            await scene.getByRole("button",{name:"Previous scene page",exact:true}).tap();
            await spatial.waitFor({state:"visible",timeout:10000});
          }

          await scene.scrollIntoViewIfNeeded();
          await scene.screenshot({path:resolve(output,"nexus-"+device.name+"-overview-3d.png")});
          await shot.waitForFunction(()=>Number(document.querySelector("[data-testid=nexus-canvas]")?.dataset.geometryCount)>1);
          const before=await canvas.screenshot();
          await scene.getByRole("button",{name:"Zoom in",exact:true}).click();
          await shot.waitForTimeout(650);
          const after=await canvas.screenshot();
          assert.notEqual(createHash("sha256").update(before).digest("hex"),createHash("sha256").update(after).digest("hex"),"Zoom must change the rendered canvas");
          await scene.getByRole("button",{name:"Reset camera",exact:true}).click();
          await shot.waitForTimeout(350);
          if(!device.touch){
            const host=scene.getByTestId("nexus-canvas");
            const initialTarget=await host.getAttribute("data-camera-target");
            await scene.getByRole("button",{name:"Pan camera",exact:true}).click();
            const rect=await canvas.boundingBox();assert.ok(rect);
            await shot.mouse.move(rect.x+rect.width*.12,rect.y+rect.height*.14);await shot.mouse.down();
            await shot.mouse.move(rect.x+rect.width*.21,rect.y+rect.height*.20,{steps:8});await shot.mouse.up();
            await shot.waitForFunction(({initialTarget})=>document.querySelector('[data-testid="nexus-canvas"]')?.dataset.cameraTarget!==initialTarget,{initialTarget});
            assert.equal(await scene.getByRole("button",{name:"Automatic rotation",exact:true}).isEnabled(),false);
            await scene.getByRole("button",{name:"Pan camera",exact:true}).click();
            await scene.getByRole("button",{name:"Reset camera",exact:true}).click();
            await shot.waitForFunction(()=>document.querySelector('[data-testid="nexus-canvas"]')?.dataset.cameraTarget?.split(",").every(v=>Math.abs(Number(v))<.001));
            await shot.waitForTimeout(550);
            assert.ok((await host.getAttribute("data-camera-target")).split(",").every(v=>Math.abs(Number(v))<.001),"Camera target must remain reset after inertia settles");
            const initialPosition=await host.getAttribute("data-camera-position");
            await scene.getByRole("button",{name:"Automatic rotation",exact:true}).click();
            await shot.waitForFunction(({initialPosition})=>{const node=document.querySelector('[data-testid="nexus-canvas"]');return node?.dataset.autoRotation==="true"&&node.dataset.cameraPosition!==initialPosition;},{initialPosition});
            await scene.getByRole("button",{name:"Automatic rotation",exact:true}).click();
            await shot.waitForFunction(()=>document.querySelector('[data-testid="nexus-canvas"]')?.dataset.autoRotation==="false");
            await scene.getByRole("button",{name:"Reset camera",exact:true}).click();await shot.waitForTimeout(350);
            await shot.emulateMedia({reducedMotion:"reduce"});
            await shot.waitForFunction(()=>document.querySelector('[aria-label="Automatic rotation"]')?.disabled===true);
            await shot.emulateMedia({reducedMotion:"no-preference"});
            await scene.screenshot({path:resolve(output,"nexus-desktop-camera-controls.png")});
          }
          const target=scene.getByTestId("nexus-spatial-node-infrastructure");
          for(let p=0;p<3&&!(await target.isVisible());p++){const next=scene.getByRole("button",{name:"Next scene page",exact:true});if(!(await next.isVisible())||!(await next.isEnabled()))break;await next.click();await shot.waitForTimeout(450);}

          await target.waitFor({state:"visible",timeout:10000});
          if(device.touch)await target.tap();else await target.click();
          await nexus.getByRole("heading",{name:"Infrastructure World",exact:true}).waitFor();
          await scene.scrollIntoViewIfNeeded();
          await shot.waitForTimeout(900);
          await scene.screenshot({path:resolve(output,"nexus-"+device.name+"-world-3d.png")});
          await shot.screenshot({path:resolve(output,"nexus-"+device.name+"-world-viewport.png")});
          await nexus.getByTestId("nexus-back").click();
          await nexus.getByRole("heading",{name:"Command Nexus",exact:true}).waitFor();
          return {device:device.name,webglCanvas:true,zoomChangedPixels:true,worldNavigation:true,projectedSpatialClick:true,mobileSectorPaging:device.touch,cameraPanAndAutoRotation:!device.touch,reducedMotionAutoRotationBlocked:!device.touch,fixture:"Synthetic development records; not production/private data"};
        });
      } finally {await capture.close();}
    }
  } finally {await nexusBrowser.close();}


  for (const outcome of ["rejected", "accepted"]) {
    const videoContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: "block" });
    const videoTransport = await installVisualFixture(videoContext, origin, "chat-interrupted");
    await videoContext.addInitScript(() => {
      const originalFetch = window.fetch.bind(window);
      const state = window.__syntheticVideo = { starts: [], statuses: [], answerStart: null, answerStatus: null };
      const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      window.fetch = async (input, init) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
        if (url.origin !== location.origin || url.pathname !== "/api/mind/media/generate") return originalFetch(input, init);
        let body = {}; try { body = JSON.parse(init?.body || "{}"); } catch { /* Unknown operations stay refused. */ }
        if (init?.method === "POST" && body.kind === "video" && body.action === "start") {
          state.starts.push(body);
          return new Promise((resolve) => { state.answerStart = (value, status) => resolve(reply(value, status)); });
        }
        if (init?.method === "POST" && body.kind === "video" && body.action === "status") {
          state.statuses.push(body);
          return new Promise((resolve) => { state.answerStatus = (value, status) => resolve(reply(value, status)); });
        }
        if (body.action === "recover") return reply({ ok: true, operations: [] });
        return reply({ ok: false, error: "Synthetic media operation refused; no provider call." }, 503);
      };
    });
    const videoPage = await videoContext.newPage();
    await videoPage.clock.install();
    await videoPage.goto(origin + "/?section=chat&chat=fixture-chat", { waitUntil: "domcontentloaded" });
    await videoPage.locator("#message-fixture-message").waitFor();
    await check(videoPage, `video-delayed-start-${outcome}`, async () => {
      await navigate(videoPage, "/?section=command", "command");
      await videoPage.getByRole("button", { name: "Create a video", exact: true }).click();
      await videoPage.getByTestId("home-command").fill(`Synthetic ${outcome} video start; no provider may be called`);
      await videoPage.getByTestId("home-command").press("Enter");
      await videoPage.waitForFunction(() => window.__syntheticVideo.starts.length === 1);
      await videoPage.getByText("Submitting the video with a saved recovery reference. No automatic generation retry will occur.", { exact: true }).filter({ visible: true }).waitFor();
      await videoPage.clock.fastForward(5500);
      assert.equal(await videoPage.getByText(/Video accepted|Rendering is in progress|Rendering video|saved video job is rendering/i).filter({ visible: true }).count(), 0);
      assert.equal(await videoPage.evaluate(() => window.__syntheticVideo.statuses.length), 0);
      await videoPage.screenshot({ path: resolve(output, `transition-video-${outcome}-submitting.png`), fullPage: false });
      if (outcome === "rejected") {
        await videoPage.evaluate(() => window.__syntheticVideo.answerStart({ ok: false, error: "Synthetic video start rejected before acceptance." }, 503));
        await videoPage.getByText("Synthetic video start rejected before acceptance.", { exact: true }).filter({ visible: true }).first().waitFor();
        await videoPage.clock.fastForward(5500);
        assert.equal(await videoPage.getByText("Submitting the video with a saved recovery reference. No automatic generation retry will occur.", { exact: true }).filter({ visible: true }).count(), 0);
        assert.equal(await videoPage.getByText(/Video accepted|Rendering is in progress|Rendering video|saved video job is rendering/i).filter({ visible: true }).count(), 0);
        assert.equal(await videoPage.evaluate(() => window.__syntheticVideo.statuses.length), 0);
      } else {
        await videoPage.evaluate(() => {
          const state = window.__syntheticVideo;
          const { operationId, chatId, prompt, aspectRatio, duration, resolution } = state.starts[0];
          const at = new Date().toISOString();
          state.job = { ownerId: "dev-user", operationId, chatId, prompt, settings: { aspectRatio, duration, resolution }, requestId: "synthetic-video-accepted", model: "synthetic-video-model", state: "accepted", createdAt: at, updatedAt: at, expiresAt: null, url: "", error: "", temporary: false };
          state.answerStart({ ok: true, state: "pending", job: state.job, requestId: state.job.requestId, model: state.job.model }, 200);
        });
        await videoPage.getByText("The saved video job is rendering. You can leave this view and resume status checks in Media recovery.", { exact: true }).filter({ visible: true }).waitFor();
        await videoPage.clock.fastForward(5500);
        await videoPage.waitForFunction(() => window.__syntheticVideo.statuses.length === 1);
        const status = await videoPage.evaluate(() => window.__syntheticVideo.statuses[0]);
        assert.equal(status.operationId, await videoPage.evaluate(() => window.__syntheticVideo.starts[0].operationId));
        await videoPage.evaluate(() => {
          const state = window.__syntheticVideo;
          const job = { ...state.job, state: "completed", url: "https://fixture.invalid/synthetic-retained-video.mp4", updatedAt: new Date().toISOString() };
          state.answerStatus({ ok: true, state: "done", job, url: job.url, requestId: job.requestId, model: job.model }, 200);
        });
        await videoPage.getByText("Video is ready in its original conversation. Its saved operation is available in Media recovery.", { exact: true }).filter({ visible: true }).waitFor();
        await videoPage.clock.fastForward(5500);
        assert.equal(await videoPage.evaluate(() => window.__syntheticVideo.statuses.length), 1);
      }
      assert.equal(await videoPage.evaluate(() => window.__syntheticVideo.starts.length), 1);
      return { outcome, delayedStartMs: 5500, startRequests: 1, statusRequests: await videoPage.evaluate(() => window.__syntheticVideo.statuses.length), receipt: outcome === "accepted" ? "synthetic-video-accepted" : null, timing: "Playwright synthetic clock", mediaTransport: "in-page synthetic fetch; all other API/external traffic intercepted", liveProviderCalls: 0 };
    });
    report[`video${outcome}Transport`] = videoTransport.summary();
    await videoContext.close();
  }
  const researchContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: "block", acceptDownloads: true });
  const researchTransport = await installVisualFixture(researchContext, origin, "chat-interrupted", { preserveOnReload: true });
  let researchArchiveReads = 0;
  const source = { title: "Synthetic inspected document", url: "https://example.invalid/inspection", query: "Synthetic research recovery", status: "inspected", excerpt: "Synthetic historical passage retained after a failed recheck.", fetchedAt: at, contentHash: "a".repeat(64), latestCheck: { status: "inaccessible", at: "2026-01-02T00:00:00.000Z" } };
  const reportRow = { reportId: "fixture-account-research", revision: 3, question: "Synthetic research recovery", result: { ok: true, configured: true, error: "", summary: "Synthetic report from account storage.", citations: [source], evidence: [source], steps: [{ query: "Synthetic research recovery", ok: true, count: 1 }], claims: [{ text: "Synthetic provider-cited claim", sourceUrls: [source.url], kind: "provider-cited" }] }, tags: [], projectId: null, archived: false, createdAt: at, updatedAt: at };
  await researchContext.route(url => url.origin === origin && url.pathname === "/api/mind/research-reports", async route => {
    assert.equal(route.request().method(), "GET");
    const owner = route.request().headers()["x-mind-expected-owner"];
    assert.ok(owner, "account archive requests must include the expected owner");
    researchArchiveReads++;
    return route.fulfill({ json: { ok: true, items: [reportRow], nextCursor: null } });
  });
  const researchPage = await researchContext.newPage();
  await researchPage.goto(origin + "/?section=chat&chat=fixture-chat", { waitUntil: "domcontentloaded" });
  await researchPage.locator("#message-fixture-message").waitFor();
  await check(researchPage, "account-research-evidence-reopen", async () => {
    await navigate(researchPage, "/?section=research", "research");
    await researchPage.getByRole("navigation", { name: "Research page" }).getByRole("button", { name: "Saved", exact: true }).click();
    const library = researchPage.getByRole("region", { name: "Saved research library" });
    await library.getByRole("button", { name: "Synthetic research recovery", exact: true }).click();
    const evidence = researchPage.getByRole("region", { name: "Research evidence" });
    await evidence.getByText("Account evidence copy: revision 3.", { exact: false }).waitFor();
    await evidence.getByText("Synthetic historical passage retained after a failed recheck.", { exact: false }).waitFor();
    await evidence.getByText("Later lookup: inaccessible; earlier evidence retained, not reverified.", { exact: true }).waitFor();
    await evidence.getByText("Synthetic provider-cited claim", { exact: true }).waitFor();
    const downloadPromise = researchPage.waitForEvent("download");
    await evidence.getByRole("button", { name: "Download Markdown", exact: true }).click();
    const download = await downloadPromise;
    const fs = await import("node:fs/promises");
    const markdown = await fs.readFile(await download.path(), "utf8");
    assert.match(markdown, /earlier evidence retained, not reverified/);
    assert.match(markdown, /Synthetic provider-cited claim/);
    assert.ok(researchArchiveReads >= 1, "the saved research report must be read from the account archive");
    return { accountArchiveReads: researchArchiveReads, historicalPassageRetained: true, attributionVisible: true, exportChecked: true, liveProviderCalls: 0 };
  });
  report.researchTransport = researchTransport.summary();
  await researchContext.close();
} catch (error) {
  const screenshot = "transition-startup-failed.png";
  if (startupPage && !startupPage.isClosed()) await startupPage.screenshot({ path: resolve(output, screenshot) }).catch(() => {});
  report.failures.push({ id: "startup", status: "failed", error: error instanceof Error ? error.message : String(error), screenshot });
}
finally { await browser.close(); }
writeFileSync(resolve(output, "transitions.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ checks: report.checks.length, failures: report.failures.length, output })); process.exitCode = report.failures.length ? 1 : 0;
