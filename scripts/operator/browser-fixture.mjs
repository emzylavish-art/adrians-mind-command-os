import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const executablePath = process.env.MIND_BROWSER_FIXTURE_CHROMIUM;
if (!executablePath) throw Error("Set MIND_BROWSER_FIXTURE_CHROMIUM to a Chromium executable.");
const directory = await mkdtemp(resolve(tmpdir(), "eve-operator-"));
const port = "4293";
const url = "http://localhost:" + port;
const server = spawn(process.execPath, ["scripts/with-app-env.mjs", "vite", "dev", "--host", "127.0.0.1", "--port", port, "--strictPort"], {
  stdio: "inherit",
  detached: true,
  env: {
    PATH: resolve("node_modules/.bin") + ":" + process.env.PATH,
    ADRIAN_DATA_DIR: directory,
    XAI_INFERENCE_ENV_FILE: resolve(directory, "absent.env"),
    VITE_AUTH_ENABLED: "true",
    BETTER_AUTH_URL: url,
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
  },
});

let browser;
try {
  let ready = false;
  for (let attempt = 0; attempt < 90 && server.exitCode === null; attempt++) {
    try { ready = (await fetch(url + "/__app-env", { signal: AbortSignal.timeout(1000) })).ok; } catch { /* server not listening yet */ }
    if (ready) break;
    await delay(500);
  }
  assert.ok(ready, "Fixture server started");
  browser = await chromium.launch({ executablePath });
  const page = await browser.newPage();
  const account = await page.request.post(url + "/api/auth/sign-up/email", {
    headers: { origin: url },
    data: { name: "Operator fixture", email: "eve@example.test", password: randomBytes(32).toString("hex") },
  });
  assert.equal(account.status(), 200);
  const owner = (await account.json()).user.id;
  await page.goto(url);
  const composer = page.locator("form[data-mind-chat-composer] textarea").first();
  await composer.fill("What is in my Dashboard?");
  await composer.press("Enter");
  await page.locator("article.turn-assistant").filter({ hasText: "Workspace totals:" }).waitFor();
  await composer.fill("list my projects");
  await composer.press("Enter");
  await page.locator("article.turn-assistant").filter({ hasText: /indexed in projects|no saved items in projects/ }).waitFor();
  console.log("PASS: signed-in Chat reads Dashboard totals and the owner project index.");
  await composer.fill("open notifications settings");
  await composer.press("Enter");
  await page.waitForURL(/pane=notifications/);

  await page.goto(url + "/?section=build");
  const task = page.getByLabel("Coding task");
  await task.fill("show cards for Social and GPT Wrapper");
  await page.getByRole("button", { name: "Plan with Grok" }).click();
  const cards = page.getByRole("region", { name: "Workspace cards" });
  await cards.getByRole("button", { name: "GPT Wrapper" }).click();
  await page.waitForURL(/gpt-wrapper/);

  await page.goto(url + "/?section=code");
  await page.getByRole("button", { name: "New thread", exact: true }).click();
  const intelligence = page.getByLabel("Intelligence message");
  await intelligence.fill("open voice settings");
  await intelligence.locator("..").getByRole("button", { name: "Send", exact: true }).click();
  await page.waitForURL(/pane=voice/);

  await page.goto(url);
  await composer.fill("open speak");
  await composer.press("Enter");
  const speak = page.getByRole("dialog", { name: "Speak", exact: true });
  await speak.getByLabel("Ask Anything").fill("show cards for Build and Social");
  await speak.getByLabel("Send to Adrian").click();
  await speak.getByRole("button", { name: "Build", exact: true }).click();
  await page.waitForURL(/section=build/);
  await speak.waitFor({ state: "hidden" });

  await page.goto(url);
  await composer.fill("open speak");
  await composer.press("Enter");
  await speak.getByRole("button", { name: "Minimize Speak" }).click();
  const float = page.getByRole("region", { name: "Floating Speak" });
  const handle = float.getByRole("button", { name: "Move Speak" });
  await handle.focus();
  const initial = await float.boundingBox();
  await handle.press("ArrowLeft");
  assert.ok((await float.boundingBox()).x < initial.x);
  await composer.fill("open general settings");
  await composer.press("Enter");
  await page.waitForURL(/pane=general/);
  assert.ok(await float.isVisible());
  if (await float.getByRole("button", { name: "Pop out" }).isVisible()) {
    await float.getByRole("button", { name: "Pop out" }).click();
    await page.waitForFunction(() => /Adrian Mind OS/.test(window.documentPictureInPicture?.window?.document.body.innerText ?? ""), undefined, { timeout: 8000 });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.speakPopout), "true");
    await page.evaluate(() => window.documentPictureInPicture.window.close());
    await float.waitFor();
    console.log("PASS: Native Speak pop-out opens and returns controls when closed.");
  }
  await float.getByRole("button", { name: "Expand Speak" }).click();
  await speak.getByRole("button", { name: "End call" }).click();

  await page.goto(url + "/?section=build");
  await task.fill("access my GitHub");
  await page.getByRole("button", { name: "Plan with Grok" }).click();
  await page.getByText(/Open Connections → GitHub/).first().waitFor();

  await task.fill("create tool Repo list to list my GitHub");
  await page.getByRole("button", { name: "Plan with Grok" }).click();
  await page.getByText(/Saved tool repo list/).first().waitFor();
  await task.fill("run saved tool repo list");
  await page.getByRole("button", { name: "Plan with Grok" }).click();
  await page.getByText(/Open Connections → GitHub/).first().waitFor();

  await page.goto(url);
  await composer.fill("access my GitHub");
  await composer.press("Enter");
  await page.getByText(/Open Connections → GitHub/).first().waitFor();

  await page.goto(url + "/?section=code");
  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await intelligence.fill("access my GitHub");
  await intelligence.locator("..").getByRole("button", { name: "Send", exact: true }).click();
  await page.getByText(/Open Connections → GitHub/).first().waitFor();

  await page.goto(url);
  await composer.fill("open speak");
  await composer.press("Enter");
  await speak.getByLabel("Ask Anything").fill("access my GitHub");
  await speak.getByLabel("Send to Adrian").click();
  await speak.getByText(/Open Connections → GitHub/).first().waitFor();
  console.log("PASS: GitHub read entered the real authenticated server operation from Chat, Build, Intelligence and Speak.");

  await speak.getByRole("button", { name: "Minimize Speak" }).click();
  const grip = await handle.boundingBox();
  const beforeDrag = await float.boundingBox();
  await page.mouse.move(grip.x + 25, grip.y + 20);
  await page.mouse.down();
  await page.mouse.move(grip.x - 55, grip.y - 19, { steps: 8 });
  await page.mouse.up();
  assert.ok((await float.boundingBox()).x < beforeDrag.x - 45);
  assert.ok((await float.boundingBox()).y < beforeDrag.y - 20);
  await float.getByRole("button", { name: "End call" }).click();
  await float.waitFor({ state: "hidden" });
  console.log("PASS: Pointer dragging and compact call teardown.");

  await page.goto(url + "/?section=build");
  const key = "sk-proj-" + randomBytes(24).toString("hex");
  let received = false;
  await page.route("**/api/mind/providers", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON();
    assert.equal(body.apiKey, key);
    assert.equal(body.expectedOwnerId, owner);
    received = true;
    await route.fulfill({ json: { saved: true, discovery: { ok: true } } });
  });
  await task.fill("");
  const saved = page.waitForResponse(response => response.url().endsWith("/api/mind/providers") && response.request().method() === "POST");
  await task.evaluate((element, value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData });
    if (element.dispatchEvent(event)) throw Error("Credential paste entered the ordinary input path.");
  }, key);
  await saved;
  assert.ok(received);
  assert.equal(await task.inputValue(), "");
  console.log("PASS: Chat, Build, Intelligence, Speak and owner-scoped credential routing.");
} finally {
  await browser?.close();
  if (server.exitCode === null) process.kill(-server.pid, "SIGTERM");
  await rm(directory, { recursive: true, force: true });
}
