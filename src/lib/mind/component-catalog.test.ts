import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {parseComponentCatalog,filterComponents,catalogPage,componentNativeSetup} from "./component-catalog.ts";
const input=JSON.parse(readFileSync(new URL("../../../public/catalog/pipedream-components.json",import.meta.url),"utf8"));
test("pinned upstream component records have unique source identifiers and real repository links",()=>{
 const actual=parseComponentCatalog(input);
 assert.equal(actual.entries.length,input.entries.length);
 assert.ok(actual.entries.length>=3000);
 const github=filterComponents(actual.entries,"github","").find(row=>row.slug==="github");
 assert.ok(github);
 assert.equal(github.logo,"/brand/logos/github.svg");
 assert.match(github.sourceUrl,/^https:\/\/github\.com\/PipedreamHQ\/pipedream\/tree\/[a-f0-9]{40}\/components\/github$/);
 for(const row of actual.entries.filter(row=>row.logo))assert.ok(readFileSync(new URL("../../../public"+row.logo,import.meta.url),"utf8").includes("<svg"));
 assert.throws(()=>parseComponentCatalog({...input,entries:[input.entries[0],input.entries[0]]}));
 assert.throws(()=>parseComponentCatalog({...input,entries:[{slug:"../escape",tree:"a".repeat(40)}]}));
});
test("100,000 records remain bounded to one rendered page",()=>{
 const values=Array.from({length:100000},(_,index)=>index);
 assert.equal(catalogPage(values,0,100000).items.length,24);
 assert.equal(catalogPage(values,8333).items.length,4);
 assert.equal(catalogPage(values,999999).items.at(-1),99999);
 assert.equal(catalogPage([],99).items.length,0);
});

test("reviewed source packages reuse only exact authorized native setup paths",()=>{
 const actual=parseComponentCatalog(input);
 const bySlug=new Map(actual.entries.map(row=>[row.slug,row]));
 assert.deepEqual(bySlug.get("github")?.setup,{kind:"oauth",name:"GitHub"});
 assert.deepEqual(componentNativeSetup("google_drive")?.setup,{kind:"oauth",name:"Google Drive"});
 assert.deepEqual(componentNativeSetup("openai")?.setup,{kind:"provider",name:"OpenAI"});
 assert.deepEqual(componentNativeSetup("supabase")?.setup,{kind:"remote",name:"Supabase",endpoint:"https://mcp.supabase.com/mcp?read_only=true"});
 for(const slug of ["slack","google_docs","github-copy","github_oauth","__proto__","constructor","toString","canva","higgsfield"])assert.equal(componentNativeSetup(slug),undefined,slug);
 assert.ok(bySlug.get("github")?.description?.includes("repositories"));
 const supported=filterComponents(actual.entries,"","",true);
 assert.ok(supported.length>=1&&supported.length<actual.entries.length);
 assert.ok(supported.every(row=>row.setup&&row.description));
 assert.deepEqual(filterComponents(actual.entries,"repositories","Developer",true).map(row=>row.slug),["github"]);
 const forged=parseComponentCatalog({...input,entries:[{slug:"github-copy",tree:"a".repeat(40),setup:{kind:"oauth",name:"GitHub"},description:"Forged",logo:"https://example.org/fake.png"}]});
 assert.equal(forged.entries[0].setup,undefined);
 assert.equal(forged.entries[0].description,undefined);
 assert.equal(forged.entries[0].logo,"");
});
