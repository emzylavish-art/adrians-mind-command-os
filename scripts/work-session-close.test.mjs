import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
const source=readFileSync(new URL('../src/components/mind/build-workspace.tsx',import.meta.url),'utf8');
const file=ts.createSourceFile('build-workspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let fn; function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='endCodingSession')fn=node;if(!fn)ts.forEachChild(node,visit)}visit(file);assert.ok(fn);
const code=ts.transpileModule(`const target = ${fn.getText(file)};`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(fetch){let notice=null,review=false,busy=false; const context={sessionId:'session-123',sessionRef:{current:'session-123'},sessionCloseFlight:{current:false},sessionCloseReview:{current:false},submittingBuild:{current:false},mounted:{current:true},workScope:{current:{generation:0}},props:{ownerId:'owner'},fetch,setSessionCloseBusy:v=>busy=v,setSessionCloseNotice:v=>notice=v,setSessionCloseNeedsReview:v=>review=v};return {context,run:new Function(...Object.keys(context),`${code};return target;`)(...Object.values(context)),state:()=>({notice,review,busy})};}
for(const [name,response,expected] of [
 ['accepted',{ok:true,closed:true,sessionId:'session-123'},/close was requested.*exit is not confirmed/],
 ['not found',{ok:true,closed:false,sessionId:'session-123'},/did not find.*does not confirm/],
 ['malformed',{ok:true},/outcome is unconfirmed/],
 ['wrong session',{ok:true,closed:true,sessionId:'other'},/outcome is unconfirmed/],
 ['rejected',{ok:false,error:'failed'},/outcome is unconfirmed/],
]) test(`session close ${name} preserves reference and gates another close`,async()=>{let calls=0;const f=fixture(async()=>{calls++;return {ok:name!=='rejected',json:async()=>response}});await f.run();assert.match(f.state().notice,expected);assert.equal(f.state().review,true);assert.equal(f.state().busy,false);assert.equal(f.context.sessionRef.current,'session-123');await f.run();assert.equal(calls,1);});
test('lost close response and duplicate click remain guarded',async()=>{let reject,calls=0;const pending=new Promise((_,r)=>reject=r);const f=fixture(()=>{calls++;return pending});const first=f.run();await f.run();assert.equal(calls,1);reject(Error('lost'));await first;assert.match(f.state().notice,/may have reached the server/);assert.equal(f.context.sessionCloseReview.current,true);});
for(const change of ['project','session','unmount'])test(`late close result does not update a changed ${change}`,async()=>{let resolve;const f=fixture(()=>new Promise(r=>resolve=r));const first=f.run();if(change==='project')f.context.workScope.current.generation++;else if(change==='session')f.context.sessionRef.current='other';else f.context.mounted.current=false;resolve({ok:true,json:async()=>({ok:true,closed:true,sessionId:'session-123'})});await first;assert.equal(f.state().notice,null);assert.equal(f.state().review,false);assert.equal(f.context.sessionCloseFlight.current,false);});
test('session close UI exposes the reference and acknowledgement in the agent panel',()=>{assert.match(source,/Coding session reference: \{sessionId\}/);assert.match(source,/I understand the close outcome is unconfirmed/);assert.doesNotMatch(fn.getText(file),/sessionStorage\.removeItem|setSessionId\(""\)/);});

test('session close does not start while a Build submission is in flight',async()=>{let calls=0;const f=fixture(async()=>{calls++;return {ok:true,json:async()=>({ok:true,closed:true,sessionId:'session-123'})}});f.context.submittingBuild.current=true;await f.run();assert.equal(calls,0);assert.match(f.state().notice,/being submitted/);});
