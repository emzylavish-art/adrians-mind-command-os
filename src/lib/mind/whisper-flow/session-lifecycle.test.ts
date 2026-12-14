import assert from "node:assert/strict";
import { it } from "node:test";
import { createWhisperSession } from "./session.ts";
import { isEditableTarget, insertTextAtCaret, type InsertTarget } from "./insert.ts";
import type { WhisperChunk, WhisperCapture, createWhisperCapture } from "./capture.ts";

class Element extends EventTarget {
  isConnected = true;
  isContentEditable = false;
}
class Field extends Element {
  value = "";
  type = "text";
  disabled = false;
  readOnly = false;
  selectionStart = 0;
  selectionEnd = 0;
  setSelectionRange(a: number, b: number) { this.selectionStart = a; this.selectionEnd = b; }
}
class Textarea extends Field {}
function fixture() {
  const field = new Textarea();
  const globals = {HTMLElement: Element, HTMLInputElement: Field, HTMLTextAreaElement: Textarea, document: {activeElement: field}};
  const old = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, {configurable:true, value});
  const target: InsertTarget = {kind:"input", el: field as unknown as HTMLTextAreaElement, start:0, end:0};
  const restores = () => { for (const [key, desc] of Object.entries(old)) {if (desc) Object.defineProperty(globalThis,key,desc); else Reflect.deleteProperty(globalThis,key);} };
  return {field,target,restores};
}
const audio = (sequence: number): WhisperChunk => ({blob:new Blob(["a".repeat(64)]),mime:"audio/webm",sequence});
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
type Options = NonNullable<Parameters<typeof createWhisperCapture>[0]>;
function fake() {
  const starts: Options[] = [];
  let cancels = 0;
  const factory = async (opts?: Options): Promise<WhisperCapture> => {
    starts.push(opts!);
    return { start:async()=>{}, pause:()=>{},resume:()=>{},stop:async()=>audio(3),cancel:()=>{cancels++},getLevel:()=>0,stream:null,mime:"audio/webm"};
  };
  return {factory,starts,cancels:()=>cancels};
}

it("dictation serializes segments and retains final audio on graceful stop", async () => {
  const f = fixture();
  const cap = fake();
  let sent = 0;
  const pending: ((result: {ok:true;text:string})=>void)[] = [];
  const session = createWhisperSession({onState:()=>{},getTarget:()=>f.target,captureFactory:cap.factory,
    transcribe:()=>{sent++; return new Promise(resolve=>pending.push(resolve));}});
  try {
    await session.start();
    cap.starts[0]!.onChunk!(audio(1));
    cap.starts[0]!.onChunk!(audio(2));
    await flush();
    assert.equal(sent,1);
    const stopped = session.stop();
    assert.equal(stopped,session.stop());
    pending.shift()!({ok:true,text:"first"});
    await flush();
    assert.equal(sent,2);
    pending.shift()!({ok:true,text:"second"});
    await flush();
    assert.equal(sent,3);
    pending.shift()!({ok:true,text:"third"});
    await stopped;
    assert.match(f.field.value,/first.*second.*third/i);
    assert.equal(session.getState().phase,"idle");
    assert.equal(session.segments.length,3);
  } finally { session.cancel(); f.restores(); }
});

it("a previous session's pending result cannot insert text after cancellation and restart", async () => {
  const f = fixture();
  const cap = fake();
  let answer!: (result: {ok:true;text:string})=>void;
  const session = createWhisperSession({onState:()=>{},getTarget:()=>f.target,captureFactory:cap.factory,
    transcribe:()=>new Promise(resolve=>{answer=resolve;})});
  try {
    await session.start();
    cap.starts[0]!.onChunk!(audio(1));
    await flush();
    session.cancel();
    await session.start();
    answer({ok:true,text:"private previous recording"});
    await flush();
    assert.equal(f.field.value,"");
    assert.equal(session.segments.length,0);
    assert.equal(session.getState().phase,"listening");
    assert.equal(cap.starts[0]!.signal?.aborted,true);
  } finally {session.cancel();f.restores();}
});

it("does not substitute a paid provider when selected browser speech is unavailable", async () => {
  const f=fixture(), cap=fake();
  let calls=0;
  const session=createWhisperSession({onState:()=>{},getTarget:()=>f.target,captureFactory:cap.factory,
    requireBrowserSpeech:()=>true,speechCtor:()=>null,transcribe:async()=>{calls++;return {ok:true,text:"wrong"};}});
  try {
    await session.start();
    assert.equal(session.getState().phase,"error");
    assert.equal(cap.starts.length,0);
    assert.equal(calls,0);
  } finally {session.cancel();f.restores();}
});

it("password fields and disconnected destinations cannot receive dictated text", () => {
  const f=fixture();
  try {
    const input = new Field();
    input.type="password";
    assert.equal(isEditableTarget(input as unknown as HTMLElement),false);
    f.field.isConnected=false;
    assert.equal(insertTextAtCaret(f.target,"private transcript").ok,false);
    assert.equal(f.field.value,"");
  } finally {f.restores();}
});
