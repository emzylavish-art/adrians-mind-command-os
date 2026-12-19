import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("missing connector logos have an accessible image role and name", () => {
  const source = read("src/components/mind/service-board.tsx");
  assert.match(source, /<span role="img" className="service-mark connector-brand-mark-missing shrink-0" aria-label=\{`\$\{label\} publisher logo unavailable`\}/);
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
