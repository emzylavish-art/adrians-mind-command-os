import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { rebindCapturedTextures } from "./texture-rebind.ts";

test("context restore replaces captured star and grain textures without touching portraits", () => {
  const previous = { star: { id: "old-star" }, grain: { id: "old-grain" } };
  const next = { star: { id: "new-star" }, grain: { id: "new-grain" } };
  const portrait = { id: "portrait" };
  const star = { map: previous.star, needsUpdate: false, uniforms: { uMap: { value: previous.star }, uColor: { value: 1 } } };
  const sky = { map: previous.grain, needsUpdate: false };
  const untouched = { map: portrait, needsUpdate: false, uniforms: { uGrain: { value: portrait } } };
  const rebound = rebindCapturedTextures({ tracked: [star, untouched], trackedSkies: [sky] }, previous, next);
  assert.equal(rebound, 3);
  assert.equal(star.map, next.star);
  assert.equal(star.uniforms.uMap.value, next.star);
  assert.equal(star.needsUpdate, true);
  assert.equal(sky.map, next.grain);
  assert.equal(untouched.map, portrait);
  assert.equal(untouched.uniforms.uGrain.value, portrait);
});

test("universe glows read the live kit texture after restore", () => {
  const source = readFileSync(new URL("../universe-scene.tsx", import.meta.url), "utf8");
  assert.match(source, /map: kit\.starSpriteTexture/);
  assert.doesNotMatch(source, /const starTex = kit\.starSpriteTexture/);
  assert.doesNotMatch(source, /starTex\.dispose\(\)/);
  const kit = readFileSync(new URL("./use-painterly-kit.ts", import.meta.url), "utf8");
  assert.match(kit, /rebindCapturedTextures\(kit, \{ star: previousStar, grain: previousGrain \}/);
});
