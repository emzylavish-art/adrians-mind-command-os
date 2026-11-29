import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(new URL("../src/routes/social.tsx", import.meta.url), "utf8");
const shell = readFileSync(new URL("../src/components/mind/social-workspace.tsx", import.meta.url), "utf8");
const page = readFileSync(new URL("../public/apps/social/index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/apps/social/app.js", import.meta.url), "utf8");

test("the Mind shell mounts the verified Social workspace without a phone-to-PC host", () => {
  assert.match(page, /data-adrian-social/);
  assert.match(page, /Your Social connections/);
  assert.match(page, /id="api-base"/);
  assert.doesNotMatch(page, /<script[^>]*data-adrian-social/);
  assert.match(app, /adrian-social:ready/);
  assert.match(app, /adrian-social:dispose/);
  assert.doesNotMatch(app, /127\.0\.0\.1:8765/);
  assert.match(shell, /querySelector<HTMLElement>\("\[data-adrian-social\]"\)/);
  assert.match(shell, /A phone cannot reach 127\.0\.0\.1:8765/);
  assert.match(shell, /Live platform connections are unverified/);
  assert.match(route, /section: "social"/);
  assert.doesNotMatch(route, /src="http:\/\/127\.0\.0\.1:8765/);
  assert.doesNotMatch(route, /X-Adrian-Secret/);
});
