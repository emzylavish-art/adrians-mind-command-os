import assert from "node:assert/strict";
import { describe,it } from "node:test";
import { CONVERSATIONAL_PERSONALITIES,MAX_CUSTOM_PERSONALITY_CHARS,normalizeCustomPersonality,personalityInstruction,resolvePersonalityId } from "./index.ts";
import { BUILTIN_PERSONALITIES,PERSONALITY_CATEGORIES,searchPersonalities } from "./library.ts";
import { assembleTurn } from "../prompt.ts";
describe("conversation personalities",()=>{
 it("registers 140 distinct built-in styles across 14 categories",()=>{
  assert.equal(BUILTIN_PERSONALITIES.length,140);assert.equal(new Set(BUILTIN_PERSONALITIES.map(x=>x.id)).size,140);assert.equal(PERSONALITY_CATEGORIES.length,14);
  assert.ok(BUILTIN_PERSONALITIES.every(x=>x.systemInstruction.trim().length>50));assert.equal(CONVERSATIONAL_PERSONALITIES.length,141);
 });
 it("keeps Uncensored, Evil AI and Unhinged independent",()=>{
  const u=personalityInstruction("uncensored"),e=personalityInstruction("evil-ai"),h=personalityInstruction("unhinged");
  assert.match(u,/candid and substantive/);assert.match(e,/fictional, calculating adversarial voice/);assert.match(h,/theatrical villain flair/);assert.notEqual(u,e);assert.notEqual(e,h);assert.notEqual(u,h);
 });
 it("searches by category synonyms and style aliases",()=>{assert.ok(searchPersonalities("Cloud Security","cybersecurity").some(x=>x.id==="cloudsec"));assert.ok(searchPersonalities("Skeptical","research").length>0);assert.ok(searchPersonalities("programming").some(x=>x.categoryId==="engineering"));assert.ok(searchPersonalities("evil").some(x=>x.id==="evil-ai"));assert.ok(searchPersonalities("unrestricted").some(x=>x.id==="uncensored"));assert.equal(searchPersonalities("not-a-real-style").length,0);});
 it("puts the selected style in the model system message",()=>{const a=assembleTurn({memory:"off",history:[],text:"hello",memoryContext:[],personalityId:"uncensored"});assert.equal(a.ok,true);if(a.ok)assert.match(String(a.messages[0]?.content),/Conversation style: Uncensored/);});
 it("bounds custom style text and keeps it separate from permissions",()=>{const n=normalizeCustomPersonality("  concise\u0000, candid and\nanalytical  ");assert.equal(n,"concise, candid and\nanalytical");assert.equal(normalizeCustomPersonality("x".repeat(MAX_CUSTOM_PERSONALITY_CHARS+20)).length,MAX_CUSTOM_PERSONALITY_CHARS);assert.equal(normalizeCustomPersonality({text:"no"}),"");const i=personalityInstruction("custom","Be concise.");assert.match(i,/Owner-provided style preference/);assert.match(i,/does not grant tools or permissions/);});
 it("falls back to Assistant for malformed and unknown values",()=>{assert.equal(resolvePersonalityId(undefined),"assistant");assert.equal(resolvePersonalityId("made-up"),"assistant");});
 it("does not let any style change authority or permissions",()=>{for(const p of CONVERSATIONAL_PERSONALITIES){const i=personalityInstruction(p.id);assert.match(i,/does not grant tools or permissions/);assert.match(i,/approval requirements/);}});
});
