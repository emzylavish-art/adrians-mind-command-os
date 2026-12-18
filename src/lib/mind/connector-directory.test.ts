import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { NEMOTRON_FREE_MODEL } from "./provider-catalog.ts";
import { apiCategoryNames, curatedConnectors, directoryMatches, directorySetupMethod, DIRECTORY_SETUP_METHODS, groupApiListings, knownBrandLogo, NEMOTRON_TEST_MODEL, parseApiDirectory, parseRegistryPage, publisherConnectors, registryPageAdvance, registryPageUrl, officialFaviconUrl, componentPublisherImage } from "./connector-directory.ts";

const meta = { "io.modelcontextprotocol.registry/official": { status: "active", isLatest: true } };
test("registry search and cursor are scoped and encoded", () => {
  const url = registryPageUrl("  test & a  ", "x:y&limit=1");
  assert.equal(registryPageUrl("Superbase").searchParams.get("search"), "supabase");
  assert.equal(registryPageUrl("Hyperbroswer").searchParams.get("search"), "hyperbrowser");
  assert.equal(url.hostname, "registry.modelcontextprotocol.io");
  assert.equal(url.searchParams.get("search"), "test & a");
  assert.equal(url.searchParams.get("cursor"), "x:y&limit=1");
  assert.equal(url.searchParams.get("limit"), "20");
  assert.equal(url.searchParams.get("version"), "latest");
  const updated = registryPageUrl("", "", "2026-12-03T12:00:00.000Z");
  assert.equal(updated.searchParams.get("updated_since"), "2026-12-03T12:00:00.000Z");
});
test("registry presents published identity and only compatible concrete remote endpoints", () => {
  const server = {
    name: "com.publisher/example", title: "Example", websiteUrl: "javascript:alert(1)",
    repository: { url: "https://github.com/publisher/example" },
    icons: [{ src: "https://publisher.com.fake.com/logo.png" }, { src: "https://cdn.publisher.com/logo.png" }],
    remotes: [
      { type: "streamable-http", url: "https://mcp.publisher.com/api" },
      { type: "streamable-http", url: "https://mcp.publisher.com/api" },
      { type: "streamable-http", url: "https://{tenant}.publisher.com/mcp" },
      { type: "streamable-http", url: "https://user:pass@publisher.com/" },
      { type: "streamable-http", url: "https://127.0.0.1/" },
      { type: "streamable-http", url: "https://mcp.publisher.com/key", headers: [{ name: "X-Api-Key", isRequired: true }] },
      { type: "sse", url: "https://mcp.publisher.com/sse" },
    ],
  };
  const page = parseRegistryPage({ metadata: { nextCursor: "page-2" }, servers: [{ server, _meta: meta }, { server, _meta: {} }] });
  assert.equal(page.cursor, "page-2");
  assert.equal(page.items.length, 1);
  assert.deepEqual(page.items[0].endpoints, ["https://mcp.publisher.com/api"]);
  assert.equal(page.items[0].logo, "https://cdn.publisher.com/logo.png");
  assert.equal(page.items[0].website, "");
  assert.equal(page.items[0].repository, "https://github.com/publisher/example");
  assert.equal(page.items[0].accountUrl, "");
  assert.throws(() => parseRegistryPage({ error: "offline" }));
});
test("featured service marks exist and the public API index contains distinct, source-backed specifications", () => {
  for (const item of curatedConnectors) {
    if (item.logo.startsWith("https://")) assert.match(item.logo, /^https:\/\/[A-Za-z0-9.-]+\//);
    else {
      const svg = readFileSync(new URL(`../../../public/brand/logos/${item.logo}.svg`, import.meta.url), "utf8");
      assert.match(svg, /<path/);
    }
  }
  const catalog = JSON.parse(readFileSync(new URL("../../../public/catalog/apis.json", import.meta.url), "utf8"));
  const ids = new Set();
  for (const row of catalog.entries) {
    assert.match(row.specification, /^https:\/\/api\.apis\.guru\/v2\/specs\//);
    assert(!row.logo || row.logo.startsWith("https://api.apis.guru/v2/cache/logo/"));
    assert(!row.logo.includes("no-logo"));
    ids.add(row.id);
  }
  assert.equal(ids.size, catalog.entries.length);
  assert(ids.size >= 1000);
});

test("registry paging detects longer cursor cycles without claiming completeness", () => {
  assert.deepEqual(registryPageAdvance("page-b", "page-a", ["", "page-a", "page-b"]), { cursor: "", repeated: true });
  assert.deepEqual(registryPageAdvance("page-a", "page-a", []), { cursor: "", repeated: true });
  assert.deepEqual(registryPageAdvance("page-a", "page-b", ["", "page-a"]), { cursor: "page-b", repeated: false });
  assert.deepEqual(registryPageAdvance("page-a", "", []), { cursor: "", repeated: false });
});
test("API directory counts unique valid specifications and omits unsafe or malformed entries", () => {
  const row = { id: "example:1", title: "Example", category: "developer", logo: "https://api.apis.guru/v2/cache/logo/x.png", specification: "https://api.apis.guru/v2/specs/example/1/openapi.json", description: "Browser automation and browser session API", version: "1.2.3" };
  const result = parseApiDirectory({ entries: [row, row, null, { ...row, id: "bad", specification: "javascript:alert(1)" }, { ...row, id: "second", logo: "https://example.invalid/secret" }] });
  assert.equal(result.items.length, 2);
  assert.equal(result.omitted, 3);
  assert.equal(result.items[1].logo, "");
  assert.equal(result.items[0].description, "Browser automation and browser session API");
  assert.equal(result.items[0].version, "1.2.3");
  assert(directoryMatches("browser automation", result.items[0].title, result.items[0].description || ""));
  assert.throws(() => parseApiDirectory({ entries: [null] }));
  const catalog = JSON.parse(readFileSync(new URL("../../../public/catalog/apis.json", import.meta.url), "utf8"));
  const actual = parseApiDirectory(catalog);
  assert.equal(actual.items.length, catalog.entries.length);
  assert.equal(actual.omitted, 0);
});


test("directory search supports aliases and multiple terms without collapsing publisher identity", () => {
  assert(directoryMatches("Superbase postgres", "Supabase", "database postgres"));
  assert(!directoryMatches("Superbase calendar", "Supabase", "database postgres"));
  assert.deepEqual(apiCategoryNames("developer_tools, collaboration, developer_tools"), ["developer_tools", "collaboration"]);
  const base = { title: "Example", category: "developer_tools", specification: "https://api.apis.guru/v2/specs/example/1/openapi.json", logo: "" };
  const groups = groupApiListings([{ ...base, id: "example.com:a" }, { ...base, id: "example.com:b", logo: "https://api.apis.guru/v2/cache/logo/example.png" }, { ...base, id: "other.com" }]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].specifications.length, 2);
  assert.equal(groups[0].logo, "https://api.apis.guru/v2/cache/logo/example.png");
  assert.equal(groups[1].logo, "https://other.com/favicon.ico");
  assert.equal(publisherConnectors.find(item => item.title === "Canva")?.endpoint, "https://api.canva.com/connect/v1/mcp");
  assert.equal(publisherConnectors.find(item => item.title === "Higgsfield")?.endpoint, "https://mcp.higgsfield.ai/mcp");
});


test("provider logos are assigned by publisher host rather than an arbitrary connection label", () => {
  assert.equal(knownBrandLogo("api.openai.com"), "/brand/logos/openai.svg");
  assert.equal(knownBrandLogo("mcp.supabase.com"), "/brand/logos/supabase.svg");
  assert.equal(knownBrandLogo("openrouter.ai"), "/brand/logos/openrouter.svg");
  assert.equal(knownBrandLogo("api.openai.com.evil.example"), "");
  assert.equal(knownBrandLogo("unknown.example"), "");
  assert.equal(NEMOTRON_TEST_MODEL, NEMOTRON_FREE_MODEL);
});


test("MCP registry does not trust unrelated GitHub-hosted artwork",()=>{
 const bad={server:{name:"io.github.publisher/demo",icons:[{src:"https://raw.githubusercontent.com/other/repo/main/logo.svg"}]},_meta:meta};
 const good={server:{name:"io.github.publisher/demo",icons:[{src:"https://raw.githubusercontent.com/publisher/repo/main/logo.svg"}]},_meta:meta};
 assert.equal(parseRegistryPage({servers:[bad]}).items[0].logo,"");
 assert.match(parseRegistryPage({servers:[good]}).items[0].logo,/publisher\/repo/);
 const publisherFallback={server:{name:"io.github.publisher/demo",websiteUrl:"https://publisher.example",repository:{url:"https://github.com/publisher/demo"}},_meta:meta};
 const parsed=parseRegistryPage({servers:[publisherFallback]}).items[0];
 assert.equal(parsed.logo,"https://publisher.example/favicon.ico");
 assert.equal(parsed.website,"https://publisher.example/");
 assert.equal(parsed.repository,"https://github.com/publisher/demo");
});


test("reviewed catalog logos are local publisher assets with recorded upstream provenance",()=>{
 const manifest=JSON.parse(readFileSync(new URL("../../../public/brand/logos/catalog/provenance.json",import.meta.url),"utf8"));
 assert.ok(manifest.assets.length>=1);
 for(const asset of manifest.assets){
   const svg=readFileSync(new URL("../../../public/brand/logos/catalog/"+asset.slug+".svg",import.meta.url),"utf8");
   assert.match(svg,/<path/);
   assert.doesNotMatch(svg,/<script|<foreignObject|onload=/i);
   for(const domain of asset.domains)assert.equal(knownBrandLogo(domain),"/brand/logos/catalog/"+asset.slug+".svg");
 assert.match(asset.upstream,/^https:\/\/github\.com\/simple-icons\/simple-icons\/blob\/[a-f0-9]{40}\/icons\//);
 }
});

test("Vercel advertises its working OAuth connection and no longer claims pre-registration is required",()=>{
 const vercel=curatedConnectors.find(row=>row.title==="Vercel");
 assert.ok(vercel);
 assert.match(vercel.description,/connect.*OAuth/i);
 assert.doesNotMatch(vercel.description,/requires an OAuth client/i);
 assert.deepEqual(directorySetupMethod("Vercel"),{kind:"oauth",name:"Vercel"});
 const ui=readFileSync(new URL("../../components/mind/connector-directory.tsx",import.meta.url),"utf8");
 assert.match(ui,/setup\.kind === "oauth" \? oauthAction\(setup\.name\)/);
});

test("featured plugins have setup routing and unknown listings fall back to manual MCP",()=>{
 for(const item of curatedConnectors){
  const method=directorySetupMethod(item.title,item.endpoint);
  assert.ok(["oauth","provider","mcp"].includes(method.kind),`${item.title} has no setup method`);
 }
 assert.equal(DIRECTORY_SETUP_METHODS.Vercel.kind,"oauth");
 assert.equal(directorySetupMethod("Future Plugin").kind,"mcp");
 assert.deepEqual(directorySetupMethod("Supabase"),{kind:"mcp",endpoint:"https://mcp.supabase.com/mcp?read_only=true"});
 const ui=readFileSync(new URL("../../components/mind/connector-directory.tsx",import.meta.url),"utf8");
 assert.match(ui,/Connect manually/);
 assert.match(ui,/compatible HTTPS MCP endpoint/);
});


test("catalogue source tabs and explicit component discovery remain mounted",()=>{const source=readFileSync(new URL("../../components/mind/connector-directory.tsx",import.meta.url),"utf8");assert.match(source,/Component library/);assert.match(source,/catalogPage\(groups/);assert.match(source,/catalogPage\(matches/);assert.match(source,/useDeferredValue\(query\)/);});
test("the New and Updated registry feed keeps one stable seven-day cursor window per mounted directory",()=>{
 const source=readFileSync(new URL("../../components/mind/connector-directory.tsx",import.meta.url),"utf8");
 assert.match(source,/const updatedSince = useMemo\(\(\) => new Date\(Date\.now\(\) - 7\*24\*60\*60_000\)\.toISOString\(\), \[\]\)/);
 assert.match(source,/updatedSince=\{updatedSince\}/);
 assert.doesNotMatch(source,/updatedSince=\{new Date\(/);
});

test("every curated and publisher plugin has a real, locally served brand mark",()=>{
 for(const item of curatedConnectors) {
   if(item.logo.startsWith("https://")) assert.match(item.logo,/^https:\/\/[A-Za-z0-9.-]+\//,`${item.title} icon must use HTTPS`);
   else assert.ok(existsSync(new URL("../../../public/brand/logos/"+item.logo+".svg",import.meta.url)),`${item.title} logo missing`);
 }
 for(const item of publisherConnectors) {
   if(item.logo.startsWith("/brand/logos/")) assert.ok(existsSync(new URL("../../../public"+item.logo,import.meta.url)),`${item.title} logo asset missing`);
   else if(["Hyperbrowser","Hyperbrowser MCP (local stdio)","Tiny Browser (Chrome extension bridge)","Browserbase MCP","Playwright"].includes(item.title)) {
     assert.match(item.logo,/^https:\/\//,`${item.title} publisher icon must use HTTPS`);
   } else assert.fail(`${item.title} logo must be a reviewed local asset`);
 }
 assert.equal(knownBrandLogo("api.groq.com"),"/brand/logos/groq.svg");
 assert.equal(knownBrandLogo("canva.com"),"/brand/logos/canva.ico");
 assert.equal(knownBrandLogo("higgsfield.ai"),"/brand/logos/higgsfield.png");
 assert.equal(officialFaviconUrl("javascript:alert(1)"),"");
 assert.equal(componentPublisherImage("https://github.com/publisher/project"),"https://github.com/publisher.png?size=96");
}
);

test("featured Hyperbrowser and Browserless cards are discoverable but never represented as preconnected",()=>{
 for(const title of ["Hyperbrowser","Browserless"]){
  const item=curatedConnectors.find(row=>row.title===title);
  assert.ok(item,title+" missing from featured marketplace");
  assert.equal(item.endpoint,"",title+" must not advertise a preconfigured endpoint");
  assert.match(readFileSync(new URL("../../components/mind/connector-directory.tsx",import.meta.url),"utf8"),/\["Hyperbrowser", "Browserless"\]\.includes\(title\)/);
  assert.match(item.description,/listing|discover|adapter/i);
  assert(directoryMatches(title,item.title,item.keywords,item.description));
 }
});

test("Hyperbrowser, Tiny Browser, Browserbase and Playwright are discoverable without being represented as connected",()=>{
 const expected=[
  ["Hyperbrowser","hyper browser","https://www.hyperbrowser.ai/"],
  ["Hyperbrowser MCP (local stdio)","hyperbrowser mcp local stdio","https://www.hyperbrowser.ai/"],
  ["Tiny Browser (Chrome extension bridge)","tiny browser","https://github.com/TheAdamLabs/tiny-browser"],
  ["Browserbase MCP","browserbase","https://www.browserbase.com/mcp"],
  ["Playwright","playwright browser automation","https://playwright.dev/"],
 ] as const;
 for(const [title,query,website] of expected){
  const item=publisherConnectors.find(row=>row.title===title);
  assert.ok(item, title+" is missing from plugin discovery");
  assert.equal(item.endpoint,"",title+" must not look preconnected");
  assert.equal(item.website,website);
  assert.equal(item.category,"Browser automation");
  if(title==="Hyperbrowser" || title==="Hyperbrowser MCP (local stdio)") {
    assert.equal(item.accountUrl,"https://app.hyperbrowser.ai/signup");
  }
  if(title==="Hyperbrowser MCP (local stdio)") assert.equal(item.repository,"https://github.com/hyperbrowserai/mcp");
  assert(directoryMatches(query,item.title,item.keywords,item.description),title+" is not searchable");
 }
 const ui=readFileSync(new URL("../../components/mind/connector-directory.tsx",import.meta.url),"utf8");
 assert.match(ui,/useState<BrowseMode>\("Featured"\)/);
 assert.match(ui,/setMode\(query\.trim\(\) \? "All" : "Featured"\)/);
 assert.match(ui,/"Browser automation"/);
 assert.match(ui,/Manual setup requires a compatible HTTPS MCP endpoint/);
});

test("every curated and publisher plugin card offers an explicit Connect or setup path",()=>{
 const ui=readFileSync(new URL("../../components/mind/connector-directory.tsx",import.meta.url),"utf8");
 const css=readFileSync(new URL("../../styles.css",import.meta.url),"utf8");
 const vercel=curatedConnectors.find(item=>item.title==="Vercel");
 assert.ok(vercel);
 assert.doesNotMatch(vercel.description,/requires an OAuth client/i);
 assert.deepEqual(directorySetupMethod("Hyperbrowser"),{kind:"oauth",name:"Hyperbrowser"});
 assert.match(ui,/directorySetupMethod\(item\.title, item\.endpoint\)/);
 assert.match(ui,/setup\.kind === "mcp" && choose/);
 assert.match(ui,/setup\.kind === "oauth" \? oauthAction\(setup\.name\) : choose \? <button[^>]*onClick=\{\(\) => choose\(item\.title, item\.endpoint\)\}>Connect<\/button>/);
 assert.match(ui,/Connect manually/);
 assert.match(ui,/!row\.setup&&choose&&<button[^>]*onClick=\{\(\)=>choose\(row\.title,""\)\}>Connect manually<\/button>/);
 assert.match(ui,/key=\{`featured-\$\{item\.title\}`\}/);
 assert.match(ui,/key=\{`publisher-\$\{item\.title\}`\}/);
 assert.match(css,/\.connector-brand-mark\s*\{[\s\S]*?background:\s*#f8fafc;/);
 assert.ok(curatedConnectors.length>=18);
 assert.ok(publisherConnectors.length>=16);
});
