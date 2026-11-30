import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspectHostedPage, pageInspectError } from "./inspect-hosted-page.ts";

describe("hosted page inspect", () => {
  it("reads a public page title without launching a browser", async () => {
    const result = await inspectHostedPage("https://example.com/", async () => ({
      ok: true,
      bytes: Buffer.from("<html><title>Example Domain</title><body>Example Domain</body></html>"),
      contentType: "text/html",
    }));
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.title, "Example Domain");
  });

  it("does not follow a redirect or a private address", () => {
    assert.match(pageInspectError("Refusing to follow redirects when downloading images."), /redirected/);
    assert.match(pageInspectError("Refusing to download that image URL (resolved to a private address)."), /not allowed/);
  });

  it("refuses a credential URL before fetching", async () => {
    let called = false;
    const result = await inspectHostedPage("https://user:pass@example.com/", async () => {
      called = true;
      return { ok: false, error: "should not fetch" };
    });
    assert.equal(called, false);
    assert.equal(result.ok, false);
  });
});
