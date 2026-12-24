import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/components/mind/chat-transcript-review.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("review.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function extract(name) { const fn = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name); assert.ok(fn); return fn.getText(file).replace(/^export\s+/, ""); }
const code = ts.transpileModule(`const DEFAULT_OPTIONS = {speaker: "all", includePartial: true};\n${extract("chatTranscriptText")}\n${extract("requestTranscriptDownload")}`, {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const {chatTranscriptText, requestTranscriptDownload} = new Function("URL", "Blob", "document", "window", `${code}; return {chatTranscriptText, requestTranscriptDownload};`)(URL, Blob, undefined, undefined);
const chat = {title:"Example",messages:[
  {id:"u",role:"user",at:"time",content:"Question",delivery:"unconfirmed",partialReply:"unfinished output",images:[{name:"photo.png",blobId:"private-blob"}]},
  {id:"a",role:"assistant",at:"",content:"Error text",kind:"error",replyStatus:"interrupted",videoUrl:"https://example.invalid/private-video"},
]};

test("default transcript keeps incomplete and uncertain evidence without media bytes or video links",()=>{
 const text=chatTranscriptText(chat);
 assert.match(text,/Saved incomplete response \(not a completed answer\):\nunfinished output/);
 assert.match(text,/Delivery state: unconfirmed/); assert.match(text,/Type: Error, not a completed answer/);
 assert.match(text,/Response state: interrupted/); assert.match(text,/photo.png/);
 assert.doesNotMatch(text,/private-blob|example\.invalid\/private-video/);
 assert.match(text,/not a full workspace archive or execution log/);
});

test("role filtering and explicit incomplete exclusion never silently imply completeness",()=>{
 const text=chatTranscriptText(chat,{speaker:"user",includePartial:false});
 assert.match(text,/Scope: user messages only/); assert.match(text,/saved incomplete response was excluded/i);
 assert.doesNotMatch(text,/unfinished output|Error text/); assert.match(text,/Question/);
 const other=chatTranscriptText({title:"Empty",messages:[]}); assert.match(other,/No messages match/);
});

test("download helper reports only a browser request and retains cleanup on failures",()=>{
 let clicked=0,removed=0,revoked=0;
 const link={click(){clicked++},remove(){removed++}};
 const fakeUrl={createObjectURL(){return 'blob:test'},revokeObjectURL(){revoked++}};
 const fakeDoc={createElement(){return link},body:{appendChild(){}}};
 const fakeWindow={setTimeout(fn){fn()}};
 const helper=new Function("URL","Blob","document","window",`${code}; return requestTranscriptDownload;`)(fakeUrl,Blob,fakeDoc,fakeWindow);
 assert.equal(helper('text','chat.txt','text/plain'),true); assert.equal(clicked,1); assert.equal(removed,1); assert.equal(revoked,1);
 link.click=()=>{throw Error('denied')}; assert.equal(helper('text','chat.txt','text/plain'),false); assert.equal(removed,2); assert.equal(revoked,2);
});

test("existing exports use the truthful formatter and no longer claim all attachment bytes",()=>{
 const app=readFileSync(new URL("../src/components/mind/command-app.tsx",import.meta.url),"utf8");
 const pane=readFileSync(new URL("../src/components/mind/chat-pane.tsx",import.meta.url),"utf8");
 assert.match(app,/chatTranscriptText\(active\)/); assert.match(app,/export_chat_request/);
 assert.doesNotMatch(app+pane,/Download transcript JSON with attachments/);
 assert.match(app+pane,/may contain attachment references/); assert.match(pane,/<ChatTranscriptReview key=\{active.id\}/);
});
