import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rename, rm, link, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import { resolve, relative, dirname, isAbsolute } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
export const FILE_LIMIT = 1_000_000;
const ARTIFACT_LIMIT = 1024 * 1024;
export const sha = value => createHash("sha256").update(value).digest("hex");
const sensitive = part => part === ".git" || part === ".data" || part === "node_modules" || /^\.env(?:$|\.)|^credentials?\.(?:json|txt|pem)$/i.test(part);
const artifactName = name => typeof name === "string" && name.length <= 80 && /^[a-z0-9][a-z0-9_-]*\.(?:bin|pdf|zip|png|jpe?g|webp|gif|wasm)$/i.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name);

export function safeRelative(input) {
  if (typeof input !== "string" || !input.length || input.length > 1000 || input.includes("\\") || [...input].some((ch) => ch.charCodeAt(0) <= 0x1f) || isAbsolute(input)) throw Error("Invalid relative workspace path.");
  const parts = input.split("/");
  if (parts.some(p => !p || p === "." || p === ".." || sensitive(p))) throw Error("This path is outside the editable workspace or protected.");
  return parts;
}
const missing = e => e?.code === "ENOENT";
async function checkedPath(root, input, createParents = false) {
  const base = await realpath(root);
  if (base !== resolve(root)) throw Error("Workspace root must not be a symlink.");
  const parts = safeRelative(input);
  let current = base;
  for (let i=0;i<parts.length;i++) {
    current=resolve(current,parts[i]);
    const last=i===parts.length-1;
    let info;
    try { info=await lstat(current); }
    catch(e) {
      if (!missing(e)) throw e;
      if (last) return {path:current,exists:false};
      if (!createParents) throw Error("Workspace parent does not exist.");
      await mkdir(current,{mode:0o700});
      info=await lstat(current);
    }
    if (info.isSymbolicLink() || (last ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())) throw Error("Symlinks, hardlinks and non-regular files cannot be edited.");
  }
  return {path:current,exists:true};
}
async function readBounded(path,max=FILE_LIMIT) {
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const before=await fd.stat();
    if(!before.isFile()||before.nlink!==1||before.size>max) throw Error("File is unsupported or exceeds the review limit.");
    const data=Buffer.alloc(before.size+1);
    let n=0;
    while(n<data.length){const read=await fd.read(data,n,data.length-n,n);if(!read.bytesRead)break;n+=read.bytesRead;}
    const after=await fd.stat();
    if(n!==before.size||before.ino!==after.ino||before.ctimeMs!==after.ctimeMs||before.size!==after.size)throw Error("File changed while being reviewed.");
    return data.subarray(0,n);
  }finally{await fd.close();}
}
async function readText(path) {
  const bytes=await readBounded(path);
  const text=bytes.toString("utf8");
  if(!Buffer.from(text,"utf8").equals(bytes)||text.includes("\0"))throw Error("Only UTF-8 text can be edited.");
  return text;
}
async function list(root,query) {
  const files=[];let scanned=0;let truncated=false;
  async function walk(folder,prefix,depth) {
    if(depth>30){truncated=true;return;}
    const entries=(await readdir(folder,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name));
    for(const entry of entries) {
      if(scanned++>=5000||files.length>=200){truncated=true;return;}
      if(sensitive(entry.name)||entry.isSymbolicLink())continue;
      const name=prefix?prefix+"/"+entry.name:entry.name;
      const path=resolve(folder,entry.name);
      if(entry.isDirectory()){await walk(path,name,depth+1);continue;}
      if(!entry.isFile())continue;
      const info=await lstat(path);
      if(!info.isFile()||info.nlink!==1)continue;
      if(query&&!name.toLowerCase().includes(query)){
        if(info.size>200000)continue;
        let text;try{text=await readText(path);}catch{continue;}
        if(!text.toLowerCase().includes(query))continue;
      }
      files.push({path:name,bytes:info.size});
    }
  }
  await walk(root,"",0);return {files,truncated};
}
export async function workspaceOperation(root,payload) {
  const {operation,cwd}=payload;
  if(operation==="list"||operation==="search") {
    const query=operation==="search"?String(payload.query||"").trim().toLowerCase():"";
    if(operation==="search"&&!query)throw Error("Enter a search term.");
    const result=await list(root,query);
    return {operation,cwd,...(operation==="list"?{files:result.files}:{matches:result.files}),truncated:result.truncated};
  }
  // Validate existence and revisions before creating any directory or touching data.
  let current;
  try{current=await checkedPath(root,payload.path);}catch(e){
    if(operation!=="write"||payload.expectedMissing!==true||e.message!=="Workspace parent does not exist.")throw e;
    safeRelative(payload.path);current={exists:false};
  }
  if(operation==="read"){
    if(!current.exists)throw Error("File not found.");
    const content=await readText(current.path);
    return {operation,cwd,path:payload.path,revision:sha(content),content};
  }
  if(!["write","rename","delete"].includes(operation))throw Error("Unsupported workspace operation.");
  const before=current.exists?await readText(current.path):"";
  if(operation==="write"){
    if(typeof payload.content!=="string"||Buffer.byteLength(payload.content)>FILE_LIMIT||payload.content.includes("\0"))throw Error("Invalid or oversized text file.");
    if(payload.expectedMissing===true?current.exists:!current.exists||(typeof payload.expectedRevision==="string"?sha(before)!==payload.expectedRevision:typeof payload.expectedContent!=="string"||payload.expectedContent!==before))throw Error("Reviewed file changed. Nothing was written.");
    current=await checkedPath(root,payload.path,true);
    const temporary=resolve(dirname(current.path),".adrian-write-"+randomUUID());
    const fd=await open(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
    try{await fd.writeFile(payload.content,"utf8");await fd.sync();}finally{await fd.close();}
    try{
      const latest=await checkedPath(root,payload.path);
      if(latest.exists!==current.exists||(latest.exists&&await readText(latest.path)!==before))throw Error("Reviewed file changed. Nothing was written.");
      if(payload.expectedMissing===true)await link(temporary,current.path);else await rename(temporary,current.path);
    }finally{await rm(temporary,{force:true});}
    return {operation,cwd,path:payload.path,before,after:payload.content,revision:sha(payload.content)};
  }
  if(!current.exists||payload.confirm!==true||typeof payload.expectedRevision!=="string"||sha(before)!==payload.expectedRevision)throw Error("Review the exact file and confirm the operation.");
  if(operation==="delete"){await rm(current.path);return {operation,cwd,path:payload.path,deleted:true};}
  let target;
  try{target=await checkedPath(root,payload.to);}catch(e){if(e.message!=="Workspace parent does not exist.")throw e;safeRelative(payload.to);}
  if(target?.exists)throw Error("Rename target exists. Nothing was overwritten.");
  target=await checkedPath(root,payload.to,true);
  if(target.exists)throw Error("Rename target exists.");
  await link(current.path,target.path);
  try{await unlink(current.path);}catch{throw Error("Rename outcome is uncertain. Both paths require review.");}
  return {operation,cwd,from:payload.path,to:payload.to};
}

export async function verifySource(root,job) {
  const p=job.payload, receipt=p.sourceReceipt;
  if(!receipt){if(p.expectedBranch)throw Error("Branch-checked Build requires reviewed files.");return null;}
  if(receipt.workspace!==job.agentId||receipt.cwd!==p.cwd||!["saved","save"].includes(receipt.policy)||!Array.isArray(receipt.files)||receipt.files.length>100)throw Error("Reviewed source does not match the isolated workspace.");
  let branch,head;
  if(p.expectedBranch){
    if(receipt.policy!=="saved"||!receipt.files.length)throw Error("A saved checkout review is required.");
    branch=(await exec("git",["-C",root,"symbolic-ref","--quiet","--short","HEAD"],{timeout:3000})).stdout.trim();
    head=(await exec("git",["-C",root,"rev-parse","--verify","HEAD"],{timeout:3000})).stdout.trim();
    if(branch!==p.expectedBranch)throw Error("Checkout branch changed. Nothing was dispatched.");
  }
  const files=[];
  for(const file of receipt.files){
    if(!file||typeof file.sha256!=="string"||!/^[a-f0-9]{64}$/.test(file.sha256))throw Error("Invalid file review.");
    const selected=await checkedPath(root,file.path);
    if(!selected.exists||sha(await readText(selected.path))!==file.sha256)throw Error("Reviewed source changed. Nothing was dispatched.");
    files.push({path:file.path,sha256:file.sha256});
  }
  return files.length?{branch,head,fileCount:files.length,sourceDigest:sha(JSON.stringify({workspace:receipt.workspace,cwd:receipt.cwd,policy:receipt.policy,files}))}:null;
}
export async function prepareArtifact(root,name) {
  if(!artifactName(name))throw Error("Invalid artifact filename.");
  const path="artifacts/"+name;
  try{if((await checkedPath(root,path)).exists)throw Error("Artifact already exists. Choose a new filename.");}
  catch(e){if(e.message!=="Workspace parent does not exist.")throw e;}
}
export async function collectArtifact(root,name) {
  const unavailable={name,status:"unavailable"};
  try{
    const file=await checkedPath(root,"artifacts/"+name);
    if(!file.exists)return unavailable;
    const bytes=await readBounded(file.path,ARTIFACT_LIMIT);
    return bytes.length?{name,status:"saved",bytes:bytes.length,sha256:sha(bytes),base64:bytes.toString("base64")}:unavailable;
  }catch{return unavailable;}
}
export async function acpRead(root,input) {
  const rel=isAbsolute(input)?relative(root,input):input;
  const file=await checkedPath(root,rel);
  if(!file.exists)throw Error("File not found.");
  return readText(file.path);
}
export async function acpWrite(root,input,content) {
  const rel=isAbsolute(input)?relative(root,input):input;
  let existing;
  try{existing=await checkedPath(root,rel);}catch(e){if(e.message!=="Workspace parent does not exist.")throw e;safeRelative(rel);existing={exists:false};}
  const review=existing.exists?{expectedContent:await readText(existing.path)}:{expectedMissing:true};
  return workspaceOperation(root,{operation:"write",path:rel,content,...review});
}
