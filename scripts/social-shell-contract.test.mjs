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
  assert.match(shell, /attachShadow\(\{ mode: "open" \}\)/);
  assert.match(shell, /replaceAll\(":root", ":host"\)/);
  assert.doesNotMatch(shell, /rel="stylesheet"/);
});

test("another account cannot read the previous Social connection from this origin", () => {
  const command = readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8");
  const guard = shell.indexOf("applySocialConnectionOwner");
  const script = shell.indexOf("panel.append(script)");
  assert.ok(guard >= 0 && script > guard);
  assert.match(command, /applySocialConnectionOwner\(window\.sessionStorage, window\.localStorage, account\?\.id \?\? null\)/);
  assert.match(command, /key=\{account\?\.id \?\? "signed-out"\}/);
  assert.match(command, /ownerId=\{account\?\.id \?\? null\}/);
  const ownerStamp = shell.indexOf("panel.dataset.socialOwner = ownerId ?? \"\"");
  const append = shell.indexOf("panel.append(script)");
  assert.ok(ownerStamp >= 0 && append > ownerStamp);
});

test("an embedded Social workspace cannot restyle or reroute the host page", () => {
  assert.match(app, /embeddedSocial/);
  assert.match(app, /adrian-social\.theme\.v1/);
  assert.doesNotMatch(app, /amcos\.theme\.v1/);
  assert.match(app, /if \(embeddedSocial\) dialog\.show\(\);\s*else dialog\.showModal\(\);/);
  assert.match(app, /result\?\.sent === false/);
  assert.match(app, /Nothing was sent\./);
  assert.match(app, /Nothing changed\./);
  assert.match(app, /not_configured/);
  assert.match(app, /queryRoot\.addEventListener\("click", onSocialActivate\)/);
  assert.doesNotMatch(app, /document\.body\.onclick/);
  assert.doesNotMatch(app, /document\.querySelectorAll\("button/);
  assert.match(app, /if \(!embeddedSocial\) window\.addEventListener\("hashchange", onSocialHashChange\)/);
  assert.match(app, /!embeddedSocial && \["localhost","127\.0\.0\.1"\]\.includes\(location\.hostname\)/);
});

test("embedded form writes read the submitted controls before the request yields", () => {
  const bindings = [
    'querySelector("#limits-form").onsubmit',
    'querySelector("#timing-form").onsubmit',
    '$("#telegram-form").onsubmit',
    '$("#campaign-form").onsubmit',
    'querySelector("#account-form").onsubmit',
  ];
  for (const marker of bindings) {
    const start = app.indexOf(marker);
    assert.ok(start >= 0, marker);
    const body = app.slice(start, start + 500);
    assert.match(body, /const form = event\.currentTarget/, marker);
    assert.doesNotMatch(body, /event\.target/, marker);
  }
});

test("a signed-out Social save cannot authorize itself after a confirmed clear", () => {
  const save = app.slice(app.indexOf('$("#save-connect").onclick'), app.indexOf('$("#sign-out").onclick'));
  assert.match(save, /socialRoot\?\.dataset\.socialOwner/);
  assert.match(save, /amcos\.social-connection-generation\.v1/);
  assert.match(save, /amcos\.social-connection-saved-generation\.v1/);
  assert.match(save, /if \(signedInOwner\)/);
  const dispose = app.slice(app.indexOf("adrian-social:dispose"));
  assert.match(dispose, /activeRefresh\?\.abort\(\)/);
});

test("embedded Social retains one named workspace landmark and the standalone main", () => {
  assert.match(page, /<main id="workspace" tabindex="-1">/);
  assert.match(shell, /querySelector<HTMLElement>\("main#workspace"\)/);
  assert.match(shell, /document\.createElement\("div"\)/);
  assert.match(shell, /workspace\.replaceWith\(embeddedWorkspace\)/);
  assert.match(shell, /aria-label="Adrian Social workspace"/);
  assert.ok(shell.indexOf("workspace.replaceWith(embeddedWorkspace)") < shell.indexOf("shadow.append(style, ...panel.childNodes)"));
});
