import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Social mounts the existing Social website assets inside Mind OS with owner scoping", () => {
  const workspace = read("../../components/mind/social-workspace.tsx");
  const route = read("../../routes/social.tsx");
  const html = read("../../../public/apps/social/index.html");
  const app = read("../../../public/apps/social/app.js");
  const css = read("../../../public/apps/social/styles.css");
  assert.match(workspace, /applySocialConnectionOwner\\(sessionStorage, localStorage, ownerId\\)/);
  assert.match(workspace, /directory \\+ "index\\.html"/);
  assert.match(workspace, /directory \\+ "styles\\.css"/);
  assert.match(workspace, /script\\.src = directory \\+ "app\\.js"/);
  assert.match(workspace, /attachShadow\\(\\{ mode: "open" \\}\\)/);
  assert.match(workspace, /adrian-social:ready/);
  assert.match(route, /section: "social"/);
  assert.match(html, /data-adrian-social/);
  assert.match(app, /embeddedSocial/);
  assert.match(css, /\\.sidebar/);
});

test("Trading mounts the existing private paper control-desk website rather than the old snapshot", () => {
  const workspace = read("../../components/mind/trading-workspace.tsx");
  assert.match(workspace, /https:\\/\\/fleet-control-desk\\.operation-beat-magnus\\.workers\\.dev\\/login/);
  assert.match(workspace, /<iframe/);
  assert.match(workspace, /title="Adrian Trading private paper control desk"/);
  assert.match(workspace, /Open full Trading website/);
  assert.match(workspace, /Paper mode only/);
  assert.doesNotMatch(workspace, /fleet-paper-desk\\.operation-beat-magnus\\.workers\\.dev/);
  assert.doesNotMatch(workspace, /<iframe[^>]+sandbox=/);
});
