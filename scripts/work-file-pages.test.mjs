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
  const args = { filePageScope, mounted: { current: true }, setFileRequests: () => {}, setFileNotice: value => { fileNotice = value; }, fetch: async (_url, options) => { requested = JSON.parse(options.body); return response; }, cwd: '', props: { ownerId: 'owner-a' }, projectId: 'project-a', runtimeChoice: 'hosted', WorkFilePageError: class WorkFilePageError extends Error { constructor(message, retryable = true) { super(message); this.retryable = retryable; } }, AbortSignal, window: { setTimeout } };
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
  const args = { filePageScope: { current: {} }, mounted: { current: true }, setFileRequests: () => {}, setFileNotice: () => {}, fetch: async () => response, cwd: '', props: { ownerId: 'owner-a' }, projectId: 'project-a', runtimeChoice: 'hosted', WorkFilePageError: class WorkFilePageError extends Error { constructor(message, retryable = true) { super(message); this.retryable = retryable; } }, AbortSignal, window: { setTimeout } };
  const run = new Function(...Object.keys(args), code)(...Object.values(args));
  await assert.rejects(run('list'), error => /did not confirm the selected project scope/.test(error.message) && error.retryable === false);
});
function hookFixture(request) {
  const file = ts.createSourceFile('work-file-pages.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === 'useWorkFilePages') fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const body = fn.getText(file).replace(/^export /, '');
  const code = ts.transpileModule(`${body}; return useWorkFilePages;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const slots = []; let position = 0, scope = 'owner-a', effectCleanup;
  const useRef = initial => { const index = position++; return slots[index] ??= { current: initial }; };
  const useState = initial => { const index = position++; if (!(index in slots)) slots[index] = initial; return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; };
  const useEffect = effect => { const index = position++; if (!(index in slots)) { slots[index] = true; effectCleanup = effect(); } };
  class WorkFilePageError extends Error { constructor(message, retryable = true) { super(message); this.retryable = retryable; } }
  const hook = new Function('useRef', 'useState', 'useEffect', 'validateWorkPage', 'WorkFilePageError', code)(useRef, useState, useEffect, validate, WorkFilePageError);
  const render = next => { if (next !== undefined) scope = next; position = 0; return hook(scope, request); };
  return { render, cleanup: () => effectCleanup?.(), WorkFilePageError };
}
test('error feedback is scoped and does not reappear on an account round trip', async () => {
  const f = hookFixture(async () => { throw Error('private'); }); let h = f.render();
  await h.load('list'); h = f.render(); assert.match(h.notice, /could not be loaded/); assert.equal(typeof h.retry, 'function');
  h = f.render('owner-b'); assert.equal(h.notice, ''); assert.equal(h.retry, undefined);
  h = f.render('owner-a'); assert.equal(h.notice, ''); assert.equal(h.retry, undefined);
});
test('non-retryable workspace mismatch blocks continuation and preserves the earlier page', async () => {
  let calls = 0; const f = hookFixture(async () => ++calls === 1 ? list(['a'], { truncated: true, nextCursor: 'a' }) : { workspace: 'other', files: [], truncated: false });
  let h = f.render(); await h.load('list'); h = f.render(); assert.equal(h.listing.rows[0].path, 'a');
  await h.load('list', true); h = f.render(); assert.match(h.notice, /different workspace/); assert.equal(h.retry, undefined); assert.equal(h.continuationBlocked, true);
  await h.load('list', true); assert.equal(calls, 2); assert.equal(h.listing.rows[0].path, 'a');
});
test('retryable page failure keeps previous paths and retries the same continuation', async () => {
  let calls = 0; const cursors = []; const f = hookFixture(async (_kind, cursor) => { cursors.push(cursor); calls++; if (calls === 2) throw Error('offline'); return cursor ? list(['b'], { truncated: false }) : list(['a'], { truncated: true, nextCursor: 'a' }); });
  let h = f.render(); await h.load('list'); h = f.render(); await h.load('list', true); h = f.render();
  assert.equal(h.listing.rows[0].path, 'a'); assert.equal(typeof h.retry, 'function'); await h.retry(); h = f.render();
  assert.deepEqual(Array.from(h.listing.rows, row => row.path), ['a', 'b']); assert.deepEqual(cursors, [undefined, 'a', 'a']); assert.equal(h.notice, '');
});
test('download path formatting quotes embedded newlines instead of inventing rows', () => {
  const file = ts.createSourceFile('work-file-pages.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === 'formatLoadedPaths') fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file);
  const code = ts.transpileModule(`${fn.getText(file).replace(/^export /, '')}; return formatLoadedPaths;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const format = new Function(code)(); const result = format([{ path: 'a\nb' }, { path: 'c' }]);
  assert.deepEqual(result.split('\n').map(line => JSON.parse(line)), ['a\nb', 'c']);
});
test('late file reads cannot open a buffer in a different Work scope', async () => {
  const file = ts.createSourceFile('build-workspace.tsx', build, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === 'openFile') fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const code = ts.transpileModule(`${fn.getText(file)}; return openFile;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let resolve, shown = 0; const scope = { current: { key: 'owner-a' } };
  const args = { filePageScope: scope, bufferKey: () => 'key', buffersRef: { current: {} }, mounted: { current: true }, runFileOperation: () => new Promise(r => { resolve = r; }), setFileNotice: () => {}, showFile: () => { shown++; }, setSelectedFile: () => {}, setPanel: () => {}, setBand: () => {} };
  const open = new Function(...Object.keys(args), code)(...Object.values(args));
  const pending = open('private.txt', { workspace: 'hosted' }); scope.current = { key: 'owner-b' }; resolve({ workspace: 'hosted', content: 'old account' }); await pending;
  assert.equal(shown, 0);
});
