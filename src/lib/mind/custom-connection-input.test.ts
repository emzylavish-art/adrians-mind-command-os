import assert from "node:assert/strict";
import test from "node:test";
import {reviewCustomConnectionInput} from "./custom-connection-input.ts";
test("public connection setup never saves a hidden bearer credential",()=>{
  for(const auth of [undefined,"none","oauth",null])assert.equal(reviewCustomConnectionInput({kind:"http",auth,token:"hidden-secret"}).ok,false);
  assert.deepEqual(reviewCustomConnectionInput({kind:"http",auth:"none"}),{ok:true,auth:"none",token:"",fields:[]});
});
test("bearer credentials are preserved exactly or rejected without mutation",()=>{
  assert.deepEqual(reviewCustomConnectionInput({kind:"mcp",auth:"bearer",token:"valid.token+/="}),{ok:true,auth:"bearer",token:"valid.token+/=",fields:[]});
  for(const token of [undefined,"","   ","a\nb","x".repeat(501),12])assert.equal(reviewCustomConnectionInput({kind:"http",auth:"bearer",token}).ok,false);
});
test("reviewed HTTP arguments cannot be silently truncated, dropped, or duplicated",()=>{
  for(const fields of [["q","q"],["q"," q "],["__proto__"],["constructor"],["prototype"],["invalid field"],[1],"q",Array.from({length:13},(_,i)=>`arg${i}`)])assert.equal(reviewCustomConnectionInput({kind:"http",fields}).ok,false);
  assert.deepEqual(reviewCustomConnectionInput({kind:"http",fields:["q"," cursor "]}),{ok:true,auth:"none",token:"",fields:["q","cursor"]});
  assert.deepEqual(reviewCustomConnectionInput({kind:"mcp",fields:["unused"]}),{ok:true,auth:"none",token:"",fields:[]});
});
