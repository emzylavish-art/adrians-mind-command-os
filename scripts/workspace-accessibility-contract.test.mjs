import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("missing connector logos have an accessible image role and name", () => {
  for (const path of ["src/components/mind/service-board.tsx", "src/components/mind/kimi-device-connect.tsx"]) {
    const source = read(path);
    assert.match(source, /<span role="img" className="service-mark connector-brand-mark-missing shrink-0" aria-label=\{`\$\{label\} publisher logo unavailable`\}/);
  }
});

test("embedded workspace main is named by its title", () => {
  const source = read("src/components/mind/embedded-workspace-page.tsx");
  assert.match(source, /<main aria-label=\{title\}/);
  assert.match(source, /<iframe[^>]*title=\{title\}/);
});

test("lazy workspace placeholders announce loading and hide decorative skeletons", () => {
  const source = read("src/components/mind/command-app.tsx");
  for (const name of ["Trading", "Adrian Social"]) {
    const fallback = source.match(new RegExp(`<Suspense fallback=\\{(<div role="status"[^\\n]*Loading ${name}…[^\\n]*?)\\}>`));
    assert.ok(fallback, name);
    assert.match(fallback[1], /className="sr-only"/);
    assert.equal((fallback[1].match(/aria-hidden="true"/g) ?? []).length, 2);
  }
});

test("active navigation icon paint follows the theme-aware rail highlight", () => {
  const css = read("src/components/mind/workspace-navigation.css");
  assert.match(css, /#mind-workspace > \.rail nav button\[aria-current="page"\] :is\(span, svg, svg \*\)\s*\{[^}]*color:\s*var\(--mind-copy\)\s*!important;[^}]*stroke:\s*currentColor\s*!important;/s);
  assert.match(css, /#mind-workspace > \.rail nav button\[aria-current="page"\] :is\(svg, svg \*\)\s*\{[^}]*fill:\s*none\s*!important;/s);
});

test("the connections board exposes setup categories when no service is verified", () => {
  const source = read("src/components/mind/service-board.tsx");
  assert.match(source, /connected\.length > 0 && !needle && <button[^\n]*aria-expanded=\{showWaiting\}/);
  assert.match(source, /showWaiting \|\| needle \|\| connected\.length === 0 \?/);
  assert.match(source, /<details key=\{band\.label\}[^\n]*open=\{needle\.length > 0\}/);
});

test("onboarding announces both progress and guidance as steps change", () => {
  const source = read("src/components/mind/first-steps.tsx");
  const start = source.indexOf('<div aria-live="polite" aria-atomic="true">');
  const end = source.indexOf('<div className="mt-3 flex flex-wrap gap-2">', start);
  assert.ok(start >= 0 && end > start);
  const announcement = source.slice(start, end);
  assert.match(announcement, /Step \{state\.step \+ 1\} of \{FIRST_STEPS\.length\}/);
  assert.match(announcement, /\{step\.title\}/);
  assert.match(announcement, /\{step\.body\}/);
  assert.match(announcement, /aria-hidden="true"/);
});


test("sign-in guidance does not claim recovery is unavailable without checking configuration", () => {
  const source = read("src/components/mind/first-steps.tsx");
  assert.doesNotMatch(source, /Password reset email is not set up/);
  assert.match(source, /If password recovery is available, use Forgot password on the sign-in form\./);
  const login = read("src/routes/login.tsx");
  assert.match(login, /openRecovery=\{recoveryConfigured \? \(\) => setPasswordRecovery\(true\) : undefined\}/);
  assert.match(login, /mode === "sign-in" && openRecovery &&/);
});
