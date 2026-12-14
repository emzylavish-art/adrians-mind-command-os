import assert from "node:assert/strict";
import test from "node:test";
import {parseApiContract} from "./api-contract.ts";
const base={openapi:"3.1.0",servers:[{url:"https://api.publisher.example/v1"}],components:{securitySchemes:{auth:{type:"http",scheme:"bearer"}},schemas:{plain:{type:"string"}}}};
function review(path:unknown,root:Record<string,unknown>={}) {
 const result=parseApiContract({...base,...root,paths:{"/items":path}});
 assert(result.ok);return result;
}
function unsupported(path:unknown,root?:Record<string,unknown>) {
 const result=review(path,root);assert.equal(result.total,1);assert.equal(result.omitted,1);assert.deepEqual(result.operations,[]);
}
const required=(schema:unknown,extra:Record<string,unknown>={})=>({name:"q",in:"query",required:true,schema,...extra});
test("malformed security requirements never become public or bearer operations",()=>{
 for(const security of [[null],[[]],["auth"],[false],[{auth:null}],[{auth:["read"]}],[{auth:""}],[{unknown:[]}],null]) unsupported({get:{security}});
 assert.equal(review({get:{security:[{}]}}).operations[0].auth,"none");
 assert.equal(review({get:{security:[{auth:[]}]}}).operations[0].auth,"bearer");
 assert.equal(review({get:{security:[]}},{security:[{auth:[]}]}).operations[0].auth,"none");
 unsupported({get:{}},{security:[null]});
});
test("required parameters with constraints that the connector cannot represent remain discovery-only",()=>{
 for(const schema of [{type:"string",const:"a"},{type:"string",not:{const:"a"}},{type:"string",nullable:true},{type:"string",format:"uri"},{$ref:"#/components/schemas/plain",minLength:8}]) unsupported({get:{parameters:[required(schema)]}});
 for(const extra of [{style:"deepObject"},{allowReserved:true},{content:{"application/json":{}}},{required:"true"},{explode:"true"}]) unsupported({get:{parameters:[required({type:"string"},extra)]}});
 assert.deepEqual(review({get:{parameters:[required({$ref:"#/components/schemas/plain"})]}}).operations[0].fields,["q"]);
 assert.deepEqual(review({get:{parameters:[required({type:"string",description:"Search term"},{style:"form",explode:true})]}}).operations[0].fields,["q"]);
});
test("ambiguous path and duplicate declarations cannot create executable operations",()=>{
 unsupported({get:null});unsupported({get:[]});unsupported({$ref:"#/paths/other",get:{}});
 unsupported({get:{servers:null}});
 unsupported({get:{parameters:[required({type:"string"}),required({type:"string"})]}});
 unsupported({get:{parameters:[{name:"x",in:"unknown"}]}});
 const overridden=review({parameters:[required({type:"integer"})],get:{parameters:[required({type:"string"})]}});
 assert.deepEqual(overridden.operations[0].fields,["q"]);
});
test("Swagger operation schemes override the root and unsupported string constraints are refused",()=>{
 const root={openapi:undefined,swagger:"2.0",host:"api.publisher.example",basePath:"/v1",schemes:["https"]};
 unsupported({get:{schemes:["http"]}},root);
 unsupported({get:{parameters:[{name:"q",in:"query",required:true,type:"string",pattern:"^x"}]}},root);
 assert.deepEqual(review({get:{parameters:[{name:"q",in:"query",required:true,type:"string"}]}},root).operations[0].fields,["q"]);
});
