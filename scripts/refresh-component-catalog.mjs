// Refresh only source metadata; does not install or run Pipedream components.
import {rename,writeFile} from "node:fs/promises";
const api="https://api.github.com/repos/PipedreamHQ/pipedream";
async function json(url){
 const response=await fetch(url,{headers:{accept:"application/vnd.github+json","user-agent":"adrian-catalog-refresh"},redirect:"error",signal:AbortSignal.timeout(60000)});
 if(!response.ok) throw Error("GitHub public catalogue returned "+response.status);
 return response.json();
}
const head=await json(api+"/commits/master");
if(!/^[a-f0-9]{40}$/.test(head.sha)||!/^[a-f0-9]{40}$/.test(head.commit?.tree?.sha))throw Error("Invalid upstream commit");
const root=await json(api+"/git/trees/"+head.commit.tree.sha);
const components=root.tree?.find(row=>row.path==="components"&&row.type==="tree");
if(root.truncated||!components||!/^[a-f0-9]{40}$/.test(components.sha))throw Error("No complete component tree");
const tree=await json(api+"/git/trees/"+components.sha);
if(tree.truncated||tree.sha!==components.sha||!Array.isArray(tree.tree)||tree.tree.length<1000)throw Error("Incomplete source tree; existing snapshot preserved");
const entries=tree.tree.filter(row=>row.type==="tree").map(row=>({slug:row.path,tree:row.sha})).sort((a,b)=>a.slug.localeCompare(b.slug,"en"));
if(entries.some(row=>! /^[a-zA-Z0-9_.-]{1,100}$/.test(row.slug)||[".",".."].includes(row.slug)||! /^[a-f0-9]{40}$/.test(row.tree))||new Set(entries.map(row=>row.slug)).size!==entries.length)throw Error("Invalid source entries");
const target=new URL("../public/catalog/pipedream-components.json",import.meta.url);
const temp=new URL("./pipedream-components.json.tmp",target);
await writeFile(temp,JSON.stringify({source:"https://github.com/PipedreamHQ/pipedream",commit:head.sha,tree:components.sha,entries})+"\n");
await rename(temp,target);
console.log("Saved "+entries.length+" source component packages; none installed");
