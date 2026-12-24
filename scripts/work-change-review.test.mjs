import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import vm from 'node:vm';
const source = readFileSync(new URL('../src/components/mind/work-change-review.tsx', import.meta.url), 'utf8');
const build = readFileSync(new URL('../src/components/mind/build-workspace.tsx', import.meta.url), 'utf8');
const helper = source.slice(source.indexOf('export function workChangeEvidence'), source.indexOf('\nfunction EvidenceContent')).replace('export function', 'function');
const js = ts.transpileModule(helper + '\nthis.workChangeEvidence = workChangeEvidence;', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const context = {}; vm.runInNewContext(js, context);
const collect = context.workChangeEvidence;
test('receipt-only changes are available and do not become an empty state', () => {
  const result = collect([], [{ path: 'src/a.ts', before: 'old', after: 'new' }], null);
  assert.equal(result.length, 1); assert.equal(result[0].source, 'receipt');
  assert.match(source, /evidence\.length === 0/);
  assert.match(build, /events=\{changedFiles\} receipt=\{buildReceipt\?\.filesChanged \?\? \[\]\} save=\{lastDiff\}/);
});
test('same-path receipt, event, and save remain separate records', () => {
  const change = { path: 'a.ts', before: '', after: 'receipt', beforeExists: false, previousPath: 'old.ts' };
  const save = { path: 'a.ts', before: 'x', after: 'y' };
  const result = collect(['a.ts', 'a.ts'], [change], save);
  assert.equal(result.length, 4);
  assert.deepEqual(Array.from(result, row => row.source), ['event', 'event', 'receipt', 'save']);
  assert.equal(new Set(Array.from(result, row => row.id)).size, 4);
  assert.equal(result[2].change.beforeExists, false); assert.equal(result[2].change.previousPath, 'old.ts');
});
test('empty evidence and absent file snapshots are explicitly distinguished', () => {
  assert.equal(collect([], [], null).length, 0);
  assert.match(source, /Not present according to this receipt/);
  assert.match(source, /not a live workspace comparison or implementation verification/);
  assert.match(source, /all matching records, including source text/);
});
