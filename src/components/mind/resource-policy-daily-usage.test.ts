import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import ts from "typescript";
import { formatResourceUsdMicros, summarizeResourcePolicyDailyUsage } from "../../lib/mind/resource-usage.ts";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("./resource-policy-daily-usage.tsx", import.meta.url), "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const moduleExports: Record<string, unknown> = {};
runInNewContext(output, {
  exports: moduleExports,
  require: (name: string) => name === "@/lib/mind/resource-policy"
    ? {}
    : name === "@/lib/mind/resource-usage"
      ? { formatResourceUsdMicros, summarizeResourcePolicyDailyUsage }
      : require(name),
});
const DailyUsage = moduleExports.ResourcePolicyDailyUsage as (props: { policy: Record<string, unknown>; usage: Record<string, unknown> }) => ReturnType<typeof createElement>;

test("daily headroom panel shows exact limits, remaining amounts, and explicit unlimited/unknown states", () => {
  const policy = { maxCallsPerDay: 10, maxTokensPerDay: null, maxDailyUsdMicros: 50_000_000, maxConcurrent: 4 };
  const usage = { day: "2026-12-15", calls: 7, tokens: "bad-count", reservedUsdMicros: "12500000", calculatedUsdMicros: "3500000", active: 2 };
  const markup = renderToStaticMarkup(createElement(DailyUsage, { policy, usage }));
  assert.match(markup, /Today’s resource usage/);
  assert.match(markup, /2026-12-15 UTC/);
  assert.match(markup, /7 \/ 10/);
  assert.match(markup, /3 remaining/);
  assert.match(markup, /Tokens counted today/);
  assert.match(markup, /Unknown/);
  assert.match(markup, /Unknown · Unlimited/);
  assert.match(markup, /Unlimited — no remaining cap/);
  assert.match(markup, /\$16\.000000/);
  assert.match(markup, /\$34\.000000 remaining/);
  assert.match(markup, /2 \/ 4/);
  assert.match(markup, /\$3\.500000 calculated from recorded token receipts/);
  assert.doesNotMatch(markup, /bad-count/);
});
