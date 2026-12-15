import { hasControlChar, replaceControlChars } from "./control-chars.ts";

/** Review only documented GET operations that fit the existing fixed HTTP connector.
 * No external refs, template hosts, unknown auth, arbitrary query credentials, writes,
 * or execution of code from the contract. The provider's operation is never called here.
 */
export type ImportableApiRead={id:string;title:string;url:string;auth:"none"|"bearer";fields:string[]};
export type ApiContractReview={ok:true;operations:ImportableApiRead[];omitted:number;total:number}|{ok:false;error:string};
const isObject=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const obj=(x:unknown):Record<string,unknown>=>isObject(x)?x:{};
const str=(x:unknown,n=120)=>typeof x==="string"?replaceControlChars(x," ").slice(0,n):"";
function resolveLocal(root:Record<string,unknown>,value:unknown) {
  if(!isObject(value))return null;
  let row=value;
  if(!Object.hasOwn(row,"$ref"))return row;
  if(Object.keys(row).length!==1)return null;
  if(typeof row.$ref!=="string"||row.$ref.length>300||!row.$ref.startsWith("#/"))return null;
  const keys=row.$ref.slice(2).split("/");
  if(keys.some(key=>!key||/[~%/]/.test(key)))return null;
  let item:unknown=root;
  for(const key of keys) {if(!Object.hasOwn(obj(item),key))return null;item=obj(item)[key];}
  if(!isObject(item))return null;
  row=item;
  return Object.hasOwn(row,"$ref")?null:row;
}
function contractSecurity(root:Record<string,unknown>,operation:Record<string,unknown>):"none"|"bearer"|null {
  const security=Object.hasOwn(operation,"security")?operation.security:root.security;
  if(security===undefined||Array.isArray(security)&&security.length===0)return "none";
  if(!Array.isArray(security)||security.length!==1)return null;
  if(!isObject(security[0]))return null;
  const schemeNames=Object.keys(security[0]);
  if(!schemeNames.length)return "none";
  if(schemeNames.length!==1)return null;
  const name=schemeNames[0];
  const scopes=security[0][name];
  if(!Array.isArray(scopes)||scopes.length!==0)return null;
  const schemes=obj(obj(root.components).securitySchemes);
  if(!Object.hasOwn(schemes,name))return null;
  const scheme=resolveLocal(root,schemes[name]);
  return scheme?.type==="http"&&String(scheme.scheme).toLowerCase()==="bearer"?"bearer":null;
}
function publicBase(value:unknown) {
  if(typeof value!=="string"||value.length>220||/[{}\\\s]/.test(value))return null;
  try{
    const url=new URL(value);
    const h=url.hostname.toLowerCase();
    if(url.protocol!=="https:"||url.username||url.password||url.hash||url.search||url.port||!h.includes(".")||/(^|\.)(localhost|local|internal|test|invalid|home|lan)$/.test(h)||/^[\d.]+$/.test(h)||h.includes(":"))return null;
    return url;
  }catch{return null}
}
function baseFor(root:Record<string,unknown>,path:Record<string,unknown>,operation:Record<string,unknown>) {
  if(typeof root.swagger==="string"&&root.swagger.startsWith("2.")){
    const schemes=Object.hasOwn(operation,"schemes")?operation.schemes:root.schemes;
    if(typeof root.host!=="string"||typeof root.basePath!=="string"&&root.basePath!==undefined||!Array.isArray(schemes)||!schemes.includes("https"))return null;
    return publicBase("https://"+root.host+(root.basePath||""));
  }
  const servers=Object.hasOwn(operation,"servers")?operation.servers:Object.hasOwn(path,"servers")?path.servers:root.servers;
  if(!Array.isArray(servers)||servers.length!==1)return null;
  const server=obj(servers[0]);
  if(Object.hasOwn(server,"variables")&&(!isObject(server.variables)||Object.keys(server.variables).length))return null;
  return publicBase(server.url);
}
function queryFields(root:Record<string,unknown>,path:Record<string,unknown>,operation:Record<string,unknown>,swagger:boolean):string[]|null {
  const combined=new Map<string,Record<string,unknown>>();
  for(const value of [path.parameters,operation.parameters]){
    if(value===undefined)continue;
    if(!Array.isArray(value)||value.length>80)return null;
    const seen=new Set<string>();
    for(const raw of value){
      const param=resolveLocal(root,raw);
      if(!param||typeof param.name!=="string"||typeof param.in!=="string"||!param.name||Object.hasOwn(param,"required")&&typeof param.required!=="boolean")return null;
      const key=param.in+":"+param.name;
      if(seen.has(key))return null;
      seen.add(key);
      combined.set(key,param);
    }
  }
  if(operation.requestBody!==undefined)return null;
  const fields:string[]=[];
  for(const param of combined.values()){
    if(!["query","header","cookie"].includes(String(param.in)))return null;
    if(param.required!==true)continue;
    if(param.in!=="query"||typeof param.name!=="string"||! /^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(param.name)||["__proto__","constructor","prototype"].includes(param.name)||/token|secret|password|api_?key|auth/i.test(param.name))return null;
    if(!swagger&&(Object.hasOwn(param,"content")||Object.hasOwn(param,"style")&&param.style!=="form"||Object.hasOwn(param,"allowReserved")&&param.allowReserved!==false||Object.hasOwn(param,"explode")&&typeof param.explode!=="boolean"))return null;
    const schema=swagger?param:resolveLocal(root,param.schema);
    const allowed=new Set(["type","title","description","example","examples","default",...(swagger?["name","in","required"]:[])]);
    if(!schema||schema.type!=="string"||Object.keys(schema).some(key=>!allowed.has(key)))return null;
    fields.push(param.name);
  }
  return fields.length<=12?fields:null;
}
export function parseApiContract(input:unknown):ApiContractReview {
  const root=obj(input);
  const swagger=typeof root.swagger==="string"&&root.swagger.startsWith("2.");
  if(!swagger&&!(typeof root.openapi==="string"&&root.openapi.startsWith("3.")))return {ok:false,error:"This API format is not supported."};
  const paths=obj(root.paths);
  const operations:ImportableApiRead[]=[];let omitted=0,total=0;
  for(const [pathKey,rawPath] of Object.entries(paths)){
    const path=obj(rawPath);
    if(!Object.hasOwn(path,"get"))continue;
    total++;
    if(!isObject(path.get)||Object.hasOwn(path,"$ref")){omitted++;continue}
    const op=path.get;
    const base=baseFor(root,path,op);
    const auth=contractSecurity(root,op);
    const fields=queryFields(root,path,op,swagger);
    // Never guess a path or silently drop required constraints.
    if(!base||auth===null||fields===null||op.deprecated===true||"$ref" in op||!/^\/[A-Za-z0-9_./~-]*$/.test(pathKey)||pathKey.startsWith("//")||pathKey.split("/").some(p=>p==="."||p==="..")){omitted++;continue}
    const url=new URL(base.href.replace(/\/$/,"")+pathKey);
    if(url.origin!==base.origin||url.href.length>300){omitted++;continue}
    const title=str(op.summary)||str(op.operationId)||pathKey;
    operations.push({id:pathKey,title,url:url.href,auth,fields});
  }
  return {ok:true,operations,omitted,total};
}
export function apiContractUrl(value:unknown):URL|null {
  if(typeof value!=="string"||value.length>1600||hasControlChar(value,{includeSpace:true,includeDel:false})||value.includes("\\"))return null;
  try{
    const url=new URL(value);
    if(url.origin!=="https://api.apis.guru"||url.username||url.password||url.search||url.hash||!url.pathname.startsWith("/v2/specs/")||!/(?:openapi|swagger)\.json$/i.test(url.pathname)||/%(?:2f|5c|2e)/i.test(url.pathname))return null;
    return url;
  }catch{return null}
}
