// Run with: node scripts/chat-transcript-keyboard.playwright.mjs [base URL]
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.argv[2] || process.env.CHAT_BASE_URL || "http://127.0.0.1:4318";
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  // A deterministic long reply lets this check run without calling a model provider.
  await page.route("**/api/mind/turn", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const paragraphs = Array.from({ length: 45 }, (_, i) => "Paragraph " + (i + 1) + ". Keyboard scrolling verification text.").join("\n\n");
    const code = "```text\n" + "wide code ".repeat(80) + "\n```";
    const text = paragraphs + "\n\n" + code + "\n\nEnd of conversation.";
    const done = {
      text, provider: "groq", model: "openai/gpt-oss-120b", usage: null, usedIds: [], requestId: null,
      gatewayRoute: { category: "chat", provider: "groq", model: "openai/gpt-oss-120b", attempts: [{ status: "success" }] },
    };
    const nl = String.fromCharCode(10, 10);
    await route.fulfill({ status: 200, contentType: "text/event-stream", body:
      "event: delta" + String.fromCharCode(10) + "data: " + JSON.stringify({ text }) + nl +
      "event: done" + String.fromCharCode(10) + "data: " + JSON.stringify(done) + nl });
  });
  await page.goto(base, { waitUntil: "networkidle" });
  const composer = page.locator("textarea:visible").first();
  await composer.fill("Show a long answer.");
  await composer.press("Enter");
  const pane = page.getByTestId("conversation-scroll-area");
  await page.getByTestId("model-router-badge").first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(700);

  const top = () => pane.evaluate(el => el.scrollTop);
  const press = async key => { await page.keyboard.press(key); await page.waitForTimeout(450); };
  assert.equal(await pane.getAttribute("tabindex"), "0");
  assert.equal(await pane.getAttribute("role"), "log");

  await pane.evaluate(el => { el.dispatchEvent(new WheelEvent("wheel", { bubbles: true })); el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 3); });
  await page.waitForTimeout(200);
  // Click a visible paragraph if possible, otherwise the transcript's inner padding.
  const point = await pane.evaluate(el => {
    const box = el.getBoundingClientRect();
    for (const p of el.querySelectorAll("article.turn-assistant p")) {
      const r = p.getBoundingClientRect();
      if (r.top > box.top + 5 && r.bottom < Math.min(box.bottom, innerHeight) - 180) return { x: r.left + 10, y: r.top + r.height / 2 };
    }
    return { x: box.left + 5, y: box.top + 20 };
  });
  await composer.focus();
  await page.mouse.click(point.x, point.y);
  assert.equal(await pane.evaluate(el => document.activeElement === el), true, "click focuses transcript");
  assert.notEqual(await pane.evaluate(el => getComputedStyle(el).outlineStyle), "none", "focus ring is visible");

  const beforeDown = await top();
  await press("ArrowDown");
  const afterDown = await top();
  assert.ok(afterDown > beforeDown, "ArrowDown increases scrollTop: " + beforeDown + " -> " + afterDown);
  await press("ArrowUp");
  const afterUp = await top();
  assert.ok(afterUp < afterDown, "ArrowUp decreases scrollTop: " + afterDown + " -> " + afterUp);

  await press("End");
  await press("PageUp");
  const pageUp = await top();
  await press("PageDown");
  assert.ok(await top() >= pageUp, "PageDown scrolls down");
  await press("Home");
  assert.ok(await top() <= 1, "Home goes to top");

  // Make horizontal overflow to verify both directions independently of the layout.
  await pane.evaluate(el => {
    const spacer = document.createElement("div");
    spacer.id = "keyboard-horizontal-spacer";
    spacer.style.cssText = "width:" + (el.clientWidth + 600) + "px;height:1px;flex:none";
    el.appendChild(spacer);
  });
  await press("ArrowRight");
  const right = await pane.evaluate(el => el.scrollLeft);
  assert.ok(right > 0, "ArrowRight scrolls transcript horizontally");
  await press("ArrowLeft");
  assert.ok(await pane.evaluate(el => el.scrollLeft) < right, "ArrowLeft scrolls transcript horizontally");
  await pane.evaluate(el => el.querySelector("#keyboard-horizontal-spacer")?.remove());

  const pre = pane.locator("pre").first();
  await pre.scrollIntoViewIfNeeded();
  await pre.click({ position: { x: 12, y: 12 } });
  assert.equal(await pre.evaluate(el => document.activeElement === el), true, "clicking code focuses the code block");
  await press("ArrowRight");
  const codeRight = await pre.evaluate(el => el.scrollLeft);
  assert.ok(codeRight > 0, "ArrowRight scrolls focused code block");
  await press("ArrowLeft");
  assert.ok(await pre.evaluate(el => el.scrollLeft) < codeRight, "ArrowLeft scrolls focused code block");

  await composer.click();
  await composer.fill("typing stays here");
  await page.waitForTimeout(300);
  const typingBefore = await top();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Home");
  await page.waitForTimeout(300);
  assert.equal(await composer.evaluate(el => document.activeElement === el), true);
  assert.equal(await composer.inputValue(), "typing stays here");
  assert.equal(await top(), typingBefore, "composer keys do not scroll transcript");

  const copy = pane.locator("article.turn-user button").filter({ hasText: "Copy" }).first();
  if (await copy.count()) {
    await copy.click();
    assert.equal(await pane.evaluate(el => document.activeElement === el), false, "button click does not move focus to transcript");
  }
  console.log(JSON.stringify({ ok: true, beforeDown, afterDown, afterUp, codeRight }));
} finally {
  await browser.close();
}
