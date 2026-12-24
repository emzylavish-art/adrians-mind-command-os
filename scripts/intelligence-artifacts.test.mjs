import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import vm from 'node:vm';
const source = readFileSync(new URL('../src/components/mind/intelligence-artifacts.tsx', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('export function filterArtifacts'), source.indexOf('\nfunction artifactTime')).replaceAll('export function', 'function');
const js = ts.transpileModule(helpers + '\nthis.filterArtifacts = filterArtifacts; this.artifactTextFilename = artifactTextFilename;', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const context = {}; vm.runInNewContext(js, context);
const { filterArtifacts, artifactTextFilename } = context;
test('artifact filter searches all names without mutating their order', () => {
  const files = Array.from({ length: 55 }, (_, i) => ({ id: String(i), name: `Report ${i}.pdf` }));
  assert.equal(filterArtifacts(files, '').length, 55);
  assert.deepEqual(Array.from(filterArtifacts(files, ' RePoRt 5 '), file => file.id), ['5', '50', '51', '52', '53', '54']);
  assert.equal(filterArtifacts(files, 'not there').length, 0);
  assert.equal(files.length, 55);
});
test('text download filenames cannot masquerade as the source document', () => {
  assert.equal(artifactTextFilename('report.pdf'), 'report-extracted.txt');
  assert.equal(artifactTextFilename('a/b\\c\u0000.txt'), 'a_b_c_-extracted.txt');
  assert.equal(artifactTextFilename('.pdf'), 'artifact-extracted.txt');
  assert.equal(artifactTextFilename(''), 'artifact-extracted.txt');
  assert.equal(artifactTextFilename('notes'), 'notes-extracted.txt');
});

function compileCopy(context) {
  const file = ts.createSourceFile('artifact.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === 'copyText') found = node; if (!found) ts.forEachChild(node, visit); }
  visit(file); assert.ok(found);
  const code = ts.transpileModule(`${found.getText(file)}; return copyText;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(context), code)(...Object.values(context));
}
function fixture(clipboard, lease = { pending: false }) {
  let status = '', copied = null, copying = false;
  const context = { navigator: { clipboard }, clipboardFlight: lease, copyGeneration: { current: 0 }, mounted: { current: true }, setStatus: value => { status = value; }, setCopiedText: value => { copied = value; }, setCopying: value => { copying = value; } };
  return { context, run: compileCopy(context), get status() { return status; }, get copied() { return copied; }, get copying() { return copying; } };
}
test('clipboard refusal keeps a manual-selection fallback', async () => {
  for (const clipboard of [undefined, { writeText: async () => { throw Error('denied'); } }]) {
    const f = fixture(clipboard); await f.run({ text: 'saved text' });
    assert.match(f.status, /copy it manually/); assert.equal(f.copied, null); assert.equal(f.copying, false);
  }
});
test('pending copy is serialized across remounts and its late completion is ignored', async () => {
  let resolve, calls = 0; const lease = { pending: false };
  const clipboard = { writeText: () => { calls++; return new Promise(r => { resolve = r; }); } };
  const old = fixture(clipboard, lease), next = fixture(clipboard, lease);
  const pending = old.run({ text: 'old' }); old.context.mounted.current = false; old.context.copyGeneration.current++;
  await next.run({ text: 'new' }); assert.equal(calls, 1); assert.match(next.status, /earlier copy is still pending/);
  resolve(); await pending; assert.equal(old.copied, null); assert.equal(lease.pending, false);
  const retry = next.run({ text: 'new' }); resolve(); await retry; assert.equal(next.copied, 'new');
});
