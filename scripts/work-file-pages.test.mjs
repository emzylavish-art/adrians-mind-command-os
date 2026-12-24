import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import vm from 'node:vm';
const source = readFileSync(new URL('../src/components/mind/work-file-pages.tsx', import.meta.url), 'utf8');
const build = readFileSync(new URL('../src/components/mind/build-workspace.tsx', import.meta.url), 'utf8');
const helper = source.slice(source.indexOf('export function validateWorkPage'), source.indexOf('\nexport function useWorkFilePages')).replace('export function', 'function');
const js = ts.transpileModule(helper + '\nthis.validate = validateWorkPage;', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const context = {}; vm.runInNewContext(js, context); const validate = context.validate;
const list = (paths, extra = {}) => ({ workspace: 'hosted', files: paths.map(path => ({ path, bytes: 4 })), ...extra });
test('listing pages merge without duplicate paths and retain destination', () => {
  const first = validate('list', list(['a', 'b'], { truncated: true, nextCursor: 'b' })).page;
  assert.equal(first.canContinue, true); assert.equal(first.cursor, 'b');
  const next = validate('list', list(['b', 'c'], { truncated: false }), first).page;
  assert.deepEqual(Array.from(next.rows, row => row.path), ['a', 'b', 'c']);
  assert.match(next.note, /duplicate/); assert.equal(next.canContinue, false);
});
test('missing continuation and unknown completeness are not presented as complete', () => {
  assert.match(validate('list', list(['a'], { truncated: true })).page.note, /limited page.*no continuation/);
  assert.match(validate('list', list(['a'])).page.note, /did not confirm/);
});
test('repeated cursors, malformed pages and workspace changes preserve previous results', () => {
  const first = validate('list', list(['a'], { truncated: true, nextCursor: 'a' })).page;
  assert.match(validate('list', list(['b'], { truncated: true, nextCursor: 'a' }), first).error, /repeated/);
  assert.match(validate('list', { workspace: 'other', files: [] }, first).error, /different workspace/);
  assert.match(validate('list', { workspace: 'hosted', files: [{ path: 'x', bytes: NaN }] }, first).error, /incomplete/);
  assert.match(validate('list', null, first).error, /Previous results were kept/);
  assert.deepEqual(Array.from(first.rows, row => row.path), ['a']);
});
test('search pages use paths and keep independent continuation', () => {
  const first = validate('search', { workspace: 'hosted', matches: [{ path: 'file' }], nextCursor: 'file', truncated: true }).page;
  assert.equal(first.rows[0].path, 'file'); assert.equal(first.canContinue, true);
  assert.match(source, /queryRef\.current === querySnapshot/);
  assert.match(build, /filePageScope\.current === scope/);
  assert.match(build, /cursor \? \{ cursor \}/);
});
test('a non-hosted continuation requires a reported workspace path', () => {
  const noPath = validate('list', { workspace: 'paired', files: [{ path: 'a', bytes: 1 }], truncated: true, nextCursor: 'a' }).page;
  assert.equal(noPath.canContinue, false); assert.match(noPath.note, /did not identify a workspace path/);
  const withPath = validate('list', { workspace: 'paired', cwd: '/work', files: [{ path: 'a', bytes: 1 }], truncated: true, nextCursor: 'a' }).page;
  assert.equal(withPath.canContinue, true);
  assert.match(build, /target\.cwd \? \{ cwd: target\.cwd \}/);
});
test('invalid continuation metadata and cursor loops are rejected', () => {
  const first = validate('list', list(['a'], { truncated: true, nextCursor: 'a' })).page;
  const second = validate('list', list(['b'], { truncated: true, nextCursor: 'b' }), first).page;
  assert.match(validate('list', list(['c'], { truncated: true, nextCursor: 'a' }), second).error, /repeated/);
  assert.match(validate('list', list(['a'], { truncated: 'false' })).error, /continuation information is invalid/);
});
test('actual file operation ignores a response after the Work scope changes', async () => {
  const file = ts.createSourceFile('build-workspace.tsx', build, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === 'runFileOperation') fn = node; if (!fn) ts.forEachChild(node, visit); }
  visit(file); assert.ok(fn);
  const code = ts.transpileModule(`${fn.getText(file)}; return runFileOperation;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let resolve, requested, fileNotice = null;
  const response = { ok: true, headers: { get: key => key === 'X-Mind-Workspace' ? 'hosted' : 'project-a' }, json: () => new Promise(r => { resolve = r; }) };
  const filePageScope = { current: { key: 'owner-a/project-a' } };
  const args = { filePageScope, mounted: { current: true }, setFileRequests: () => {}, setFileNotice: value => { fileNotice = value; }, fetch: async (_url, options) => { requested = JSON.parse(options.body); return response; }, cwd: '', props: { ownerId: 'owner-a' }, projectId: 'project-a', runtimeChoice: 'hosted', WorkFilePageError: class WorkFilePageError extends Error {}, AbortSignal, window: { setTimeout } };
  const run = new Function(...Object.keys(args), code)(...Object.values(args));
  const pending = run('list', undefined, undefined, { cursor: 'a' });
  await new Promise(r => setImmediate(r));
  filePageScope.current = { key: 'owner-b/project-b' };
  resolve({ ok: true, result: { files: [{ path: 'old.txt', bytes: 1 }], truncated: false } });
  assert.equal(await pending, null); assert.equal(fileNotice, null); assert.equal(requested.cursor, 'a');
});
test('file operation preserves a scope-confirmation error for the paging UI', async () => {
  const file = ts.createSourceFile('build-workspace.tsx', build, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === 'runFileOperation') fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file);
  const code = ts.transpileModule(`${fn.getText(file)}; return runFileOperation;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const response = { ok: true, headers: { get: key => key === 'X-Mind-Workspace' ? 'hosted' : null }, json: async () => ({ ok: true, result: { files: [] } }) };
  const args = { filePageScope: { current: {} }, mounted: { current: true }, setFileRequests: () => {}, setFileNotice: () => {}, fetch: async () => response, cwd: '', props: { ownerId: 'owner-a' }, projectId: 'project-a', runtimeChoice: 'hosted', WorkFilePageError: class WorkFilePageError extends Error {}, AbortSignal, window: { setTimeout } };
  const run = new Function(...Object.keys(args), code)(...Object.values(args));
  await assert.rejects(run('list'), /did not confirm the selected project scope/);
});
