import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import ts from "typescript";
import { DEFAULT_RESOURCE_POLICY, readResourcePolicy } from "../../lib/mind/resource-policy.ts";
import { describeResourceUsageWindow, exportResourceOperationsCsv, filterResourceOperationDetails, filterResourceOperations, formatResourceCost, formatResourceTokenCount, formatResourceUsdMicros, getResourceOperationEvidence, getResourceUsageFacets, summarizeResourceOperations } from "../../lib/mind/resource-usage.ts";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("./resource-settings.tsx", import.meta.url), "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const moduleExports: Record<string, unknown> = {};
runInNewContext(output, {
  exports: moduleExports,
  require: (name: string) => name === "@/lib/mind/resource-policy"
    ? { DEFAULT_RESOURCE_POLICY, readResourcePolicy }
    : name === "@/lib/mind/resource-usage"
      ? { describeResourceUsageWindow, exportResourceOperationsCsv, filterResourceOperationDetails, filterResourceOperations, formatResourceCost, formatResourceTokenCount, formatResourceUsdMicros, getResourceOperationEvidence, getResourceUsageFacets, summarizeResourceOperations }
      : name === "./resource-policy-daily-usage"
        ? { ResourcePolicyDailyUsage: () => null }
        : require(name),
});
const ResourceSettings = moduleExports.ResourceSettings as (props: { ownerKey: string | null; accessToken?: string | null }) => ReturnType<typeof createElement>;

test("resource policy settings stay sign-in gated and never expose editable controls signed out", () => {
  const markup = renderToStaticMarkup(createElement(ResourceSettings, { ownerKey: null }));
  assert.match(markup, /Resource policy/);
  assert.match(markup, /Sign in to manage account resource limits/);
  assert.doesNotMatch(markup, /Save resource policy|Pricing table JSON/);
});

test("resource policy settings do not claim an account policy before the owner read completes", () => {
  const markup = renderToStaticMarkup(createElement(ResourceSettings, { ownerKey: "owner-1", accessToken: "preview-token" }));
  assert.match(markup, /Retry loading policy/);
  assert.doesNotMatch(markup, /Recent usage evidence|Not a complete history|Last 30 days/);
  assert.doesNotMatch(markup, /Save resource policy|Pricing table JSON/);
  assert.doesNotMatch(markup, /preview-token/);
});

test("resource policy pricing validation reuses the bounded canonical schema", () => {
  const parsed = readResourcePolicy({ ...DEFAULT_RESOURCE_POLICY, prices: { "openai:gpt-example": { revision: "fixture-r1", inputUsdMicrosPerMillion: 10, outputUsdMicrosPerMillion: 20 } } });
  assert.deepEqual(parsed.prices["openai:gpt-example"], { revision: "fixture-r1", inputUsdMicrosPerMillion: 10, outputUsdMicrosPerMillion: 20 });
  assert.throws(() => readResourcePolicy({ ...DEFAULT_RESOURCE_POLICY, prices: { "bad key": { revision: "r1", inputUsdMicrosPerMillion: -1, outputUsdMicrosPerMillion: 20 } } }), /Invalid pricing entry/);
});
