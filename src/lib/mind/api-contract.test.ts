import assert from "node:assert/strict";
import test from "node:test";
import {apiContractUrl,parseApiContract} from "./api-contract.ts";
import {fetchApiContract} from "./api-contract.server.ts";
const base={openapi:"3.0.3",servers:[{url:"https://api.publisher.example/v1"}],components:{securitySchemes:{auth:{type:"http",scheme:"bearer"}}}};
test("catalogue imports only explicit compatible GET operations and never guesses authorization",()=>{
 const parsed=parseApiContract({...base,paths:{
 "/public":{get:{summary:"Public read"}},
 "/private":{get:{security:[{auth:[]}],parameters:[{in:"query",name:"q",required:true,schema:{type:"string"}}]}},
 "/items/{id}":{get:{}},
 "/write":{post:{}},
 "/oauth":{get:{security:[{oauth:[]}]}},
 "/typed":{get:{parameters:[{in:"query",name:"count",required:true,schema:{type:"integer"}}]}},
 "/secret":{get:{parameters:[{in:"query",name:"api_key",required:true,schema:{type:"string"}}]}},
 "/server":{get:{servers:[{url:"https://{tenant}.example.org"}]}},
 }});
 assert.equal(parsed.ok,true);if(!parsed.ok)return;
 assert.deepEqual(parsed.operations.map(o=>[o.id,o.auth,o.fields]),[["/public","none",[]],["/private","bearer",["q"]]]);
 assert.equal(parsed.omitted,5);
});
test("contract review restricts metadata origin and never calls the publisher endpoint",async()=>{
 for(const url of ["https://evil.example/v2/specs/openapi.json","https://api.apis.guru.evil.example/v2/specs/openapi.json","https://api.apis.guru/v2/specs/a/../openapi.json?x=1","https://api.apis.guru/v2/specs/a/swagger.json#x"])assert.equal(apiContractUrl(url),null);
 const result=await fetchApiContract("https://api.apis.guru/v2/specs/publisher/1/openapi.json",async(url,init)=>{
  assert.equal(new URL(String(url)).origin,"https://api.apis.guru");assert.equal(init?.credentials,"omit");assert.equal(init?.redirect,"error");assert.equal(new Headers(init?.headers).has("authorization"),false);
  return Response.json({...base,paths:{"/items":{get:{}}}});
 });
 assert.equal(result.ok,true);
 assert.equal((await fetchApiContract("https://evil.example/openapi.json",async()=>{throw Error("must not call")})).ok,false);
});
test("public contracts using localhost, variables, relative servers or uncertain auth stay discovery-only",()=>{
 for(const servers of [[{url:"https://127.0.0.1"}],[{url:"https://service.internal"}],[{url:"/api"}],[{url:"https://one.example"},{url:"https://two.example"}]]){
  const result=parseApiContract({...base,servers,paths:{"/items":{get:{}}}});assert.equal(result.ok&&result.operations.length,0);
 }
});
