import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import vm from 'node:vm';
import { messageWindow } from '../src/lib/mind/render-window.ts';

const source = readFileSync(new URL('../src/components/mind/chat-message-search.tsx', import.meta.url), 'utf8');
const fn = source.slice(source.indexOf('export function searchMessageText'), source.indexOf('\nexport function ChatMessageSearch'));
const js = ts.transpileModule(fn.replace('export function', 'function') + '\nthis.searchMessageText = searchMessageText;', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const scope = {}; vm.runInNewContext(js, scope);
const search = scope.searchMessageText;
const messages = [
  { id: 'one', role: 'user', content: 'Please find the project', at: '' },
  { id: 'two', role: 'assistant', content: 'Project details', partialReply: 'An unfinished PROJECT response', at: '' },
  { id: 'three', role: 'assistant', content: 'Unrelated', at: '' },
];
test('finds text case-insensitively and separates incomplete text', () => {
  const result = search(messages, '  Project  ');
  assert.equal(result.total, 3);
  assert.deepEqual(Array.from(result.hits, hit => [hit.id, hit.kind]), [['one', 'message'], ['two', 'message'], ['two', 'partial']]);
  assert.equal(search(messages, '').total, 0);
  assert.equal(search(messages, 'absent').total, 0);
});
test('filters user, assistant and incomplete response independently', () => {
  assert.deepEqual(Array.from(search(messages, 'project', 'user').hits, h => h.id), ['one']);
  assert.deepEqual(Array.from(search(messages, 'project', 'assistant').hits, h => h.kind), ['message']);
  assert.deepEqual(Array.from(search(messages, 'project', 'partial').hits, h => h.kind), ['partial']);
});
test('bounds results while retaining an accurate count and useful snippets', () => {
  const many = Array.from({ length: 45 }, (_, i) => ({ id: String(i), role: 'user', content: `${'a'.repeat(100)}needle${'b'.repeat(120)}` }));
  const result = search(many, 'needle');
  assert.equal(result.total, 45); assert.equal(result.hits.length, 30);
  assert.match(result.hits[0].excerpt, /^…a+needleb+…$/);
  assert.ok(result.hits[0].excerpt.length < many[0].content.length);
});
test('a match in older history can be included in the rendered window', () => {
  const many = Array.from({ length: 500 }, (_, i) => ({ id: String(i), role: 'user', content: i === 3 ? 'special phrase' : 'other' }));
  const hit = search(many, 'special phrase').hits[0];
  assert.equal(messageWindow(many).messages.some(m => m.id === hit.id), false);
  assert.equal(messageWindow(many, 100, hit.id).messages.some(m => m.id === hit.id), true);
});
