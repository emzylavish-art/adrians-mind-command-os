// Spatial Graph HUD ↔ Canvas wiring contracts (source-level).
// Guards: stylesheet import, reference control testids, key routing through the
// tested recognizer, real pose recording, hue filter. Plain `r` must never be
// claimed here — it stays camera reset (gestures.test.ts pins the mapping).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const hud = read("./spatial-graph-hud.tsx");
const canvas = read("../nexus-canvas.tsx");
const treeModel = read("./spatial-tree.ts");
const dashboardCss = read("../nexus.css");
const sceneArt = read("../nexus-scene-art.ts");
const cosmosStyle = read("./cosmos-reference-style.ts");

describe("Spatial Graph HUD", () => {
  it("imports its stylesheet", () => {
    assert.match(hud, /import "\.\/spatial-graph\.css";/);
  });

  it("exposes every reference control the drawer and bars need", () => {
    for (const id of ["sg-tree", "sg-customize", "sg-customize-open", "sg-preset-", "sg-bottombar", "sg-morph", "sg-record", "sg-clean", "sg-clean-return", "sg-rec-badge", "sg-shape-"]) {
      assert.ok(hud.includes(id), `missing testid ${id}`);
    }
    assert.match(hud, /aria-label="Close customize drawer"/);
    assert.match(hud, /aria-label="Workspace tree"/);
    assert.match(hud, /aria-label="Search the workspace tree"/);
  });

  it("renders presets from the shared catalogue and swaps sliders for Writing City", () => {
    assert.match(hud, /SHAPES\.map\(/);
    assert.match(hud, /VIEW_PRESETS/);
    assert.match(hud, /shape === "city"[\s\S]*?Tower height/);
    assert.match(hud, /Street width/);
    assert.match(hud, /Colour/);
    assert.match(hud, /Reset Planet/);
    // Reference frame t019: city mode shows Size + Stardust and its own reset.
    assert.match(hud, /role="radiogroup" aria-label="Colour"/);
    assert.match(hud, /sg-hue-/);
    assert.match(hud, /Reset Writing City[\s\S]{0,1200}sg-hue-/);
    assert.match(hud, /Reset Writing City/);
  });

  it("keeps notes in a searchable nested tree with a real active folder", () => {
    assert.doesNotMatch(hud, /tab === "notes" && notes\.map/);
    assert.match(hud, /spatialTreeModel\(tree, query, expandedWorlds\)/);
    assert.match(hud, /treeModel\.groups\.map/);
    assert.match(hud, /treeModel\.matchingNotes/);
    assert.match(hud, /aria-current=\{folder\.world === activeWorld/);
    assert.match(hud, /aria-expanded=\{expanded\}/);
    assert.match(hud, /aria-controls=\{groupId\}/);
    assert.match(hud, /data-testid=\{"sg-tree-toggle-" \+ folder\.world\}/);
    assert.match(treeModel, /const notesByWorld = new Map/);
    assert.match(treeModel, /const matchingWorlds = \[\.\.\.new Set\(matchingNotes\.map/);
    assert.match(canvas, /NEXUS_WORLDS\.map/);
    assert.match(canvas, /records\.map\(r=>\(\{id:r\.id,name:r\.name,kind:"record" as const,world:r\.world\}\)\)/);
    assert.match(canvas, /activeWorld=\{shownScene\.nodes\[0\]\?\.world\?\?world\}/);
    assert.match(canvas, /shownScene\.nodes\.some\(n=>n\.id===id\)/);
  });
});

describe("Canvas spatial wiring", () => {
  it("mounts the HUD behind a Graph layer toggle", () => {
    assert.match(canvas, /import { SpatialGraphHud }/);
    assert.match(canvas, /<SpatialGraphHud/);
    assert.match(canvas, /data-testid="sg-toggle"/);
    assert.match(canvas, /aria-pressed=\{spatial\}/);
  });

  it("matches the reference's quiet spatial labels without shrinking phone hit targets", () => {
    assert.match(canvas, /data-spatial-active=\{spatial \? "true" : "false"\}/);
    assert.match(canvas, /aria-label=\{n\.name\+" "\+\(n\.count!==undefined\?n\.count\+" records":stateLabels\[n\.state\]\)\}/);
    assert.match(dashboardCss, /\.nexus-root\[data-world=nexus\] \.nexus-stage\[data-spatial-active=true\] \.nexus-node-label/);
    assert.match(dashboardCss, /font-size: 9px/);
    assert.match(dashboardCss, /background: transparent/);
    assert.match(dashboardCss, /min-height: 44px/);
  });

  it("routes keys through the tested recognizer and the palette guard", () => {
    assert.match(canvas, /spatialKeyEligible\(e\.target,Boolean\(document\.querySelector\("\[data-testid='os-command-palette'\]"\)\)\)/);
    assert.match(canvas, /spatialKeyAction\(e\.key,e\.shiftKey,e\.metaKey\|\|e\.ctrlKey\)/);
    assert.match(canvas, /action==="clean"\)setClean\(v=>!v\)/);
    assert.match(canvas, /action==="record"\)setRecording\(v=>!v\)/);
    // The spatial handler never defines a "reset" action; plain r reaches the
    // original camera-reset handler below instead.
    assert.doesNotMatch(canvas, /spatialKeyAction[\s\S]{0,400}action==="reset"/);
  });

  it("records real camera poses to a downloadable path and tints via hue", () => {
    assert.match(canvas, /pose:\(\)=>camera&&controls\?/);
    assert.match(canvas, /nexus-camera-path\.json/);
    assert.match(canvas, /controller\.current\?\.pose\(\)/);
    assert.match(canvas, /hue-rotate\(/);
  });

  it("feeds the whole-world tree from the shared catalogue and real records", () => {
    assert.match(canvas, /const tree=useMemo\(\(\)=>\{/);
    assert.match(canvas, /folderCounts=new Map\(scene\.nodes\.filter/);
    assert.match(canvas, /NEXUS_WORLDS\.map/);
    assert.match(canvas, /const notes=records\.map/);
  });

  it("drives the scene from the tested layouts and gesture recognizers", () => {
    assert.match(canvas, /spatialLayout\(shapeRef\.current/);
    assert.match(canvas, /easeInOutCubic/);
    assert.match(canvas, /routeLiftFromParams\(paramsRef\.current\)/);
    assert.match(canvas, /particleSpeedFromParams\(paramsRef\.current\)/);
    assert.match(canvas, /recognizeSwipe\(\[/);
    assert.match(canvas, /applyPinchToSpread\(p\.spread/);
    assert.match(canvas, /action==="spread-in"/);
    assert.match(canvas, /action==="spread-out"/);
    assert.match(canvas, /dataset\.spatialShape/);
    assert.match(canvas, /dataset\.spatialSpread/);
  });

  it("morphs formations with a real flight flag and hover neighbourhood", () => {
    assert.match(canvas, /morphState\.current\(true\)/);
    assert.match(canvas, /morphState\.current\(false\)/);
    assert.match(canvas, /morphing=\{morphing\}/);
    assert.match(canvas, /function setNeighborhood/);
    assert.match(canvas, /controller\.current\?\.hover\(n\.id\)/);
    assert.match(canvas, /edges\.visible=!morph/);
  });

  it("applies quiet reference art only to the root Spatial Cosmos", () => {
    assert.match(cosmosStyle, /world === "nexus" && spatialLayer && shape === "cosmos"/);
    assert.match(canvas, /quietCosmosActive\(v\.world,spatialOn,shapeRef\.current\)/);
    assert.match(canvas, /worldScene\.backgroundIntensity=quietCosmos\?QUIET_COSMOS_STYLE\.backgroundIntensity:1/);
    assert.match(canvas, /art\.node\(n,v\.world==="nexus",quietCosmos\)/);
    assert.match(canvas, /art\.environment\(v\.world,v\.scene\.nodes\[0\],environmentRadius,quietCosmos\)/);
    assert.match(sceneArt, /if\(overview&&quietSpatial\)/);
    assert.match(sceneArt, /QUIET_COSMOS_STYLE\.orbitOpacityScale/);
    assert.match(sceneArt, /QUIET_COSMOS_STYLE\.pointOpacityScale/);
    assert.match(sceneArt, /const farPointSizeScale=quietSpatial\?QUIET_COSMOS_STYLE\.farPointSizeScale:1/);
    assert.match(sceneArt, /size:1\.1\*farPointSizeScale/);
    assert.match(sceneArt, /const upperRoll=random\(\)/);
    assert.match(sceneArt, /upperRoll<QUIET_COSMOS_STYLE\.nearPointUpperArcBias/);
    assert.match(sceneArt, /upperRoll<QUIET_COSMOS_STYLE\.nearPointUpperArcBias\+QUIET_COSMOS_STYLE\.nearPointLowerWarmBias\)a=Math\.PI\*QUIET_COSMOS_STYLE\.nearPointLowerWarmArcStart\+random\(\)\*Math\.PI\*QUIET_COSMOS_STYLE\.nearPointLowerWarmArcSpan/);
    assert.match(sceneArt, /else a=random\(\)\*Math\.PI\*2/);
    assert.match(sceneArt, /cosmosNearPointRadius\(sample,quietSpatial\)/);
    assert.match(sceneArt, /Math\.sin\(a\)\*r\*\.84\+\(quietSpatial\?r\*QUIET_COSMOS_STYLE\.nearPointVerticalBias:0\)/);
    assert.match(sceneArt, /if\(i%7===0\|\|\(Math\.sin\(a\)>\.35&&i%3===0\)\|\|\(Math\.sin\(a\)<-\.65&&i%2===0\)\)/);
    assert.match(sceneArt, /const colorSample=\(a\/\(Math\.PI\*2\)\+\(colorRandom\(\)-\.5\)\*\.08\+1\)%1/);
    assert.match(sceneArt, /cosmosNearPointColor\(colorSample,true\)/);
    assert.match(sceneArt, /nearGeo\.setAttribute\("color",new T\.Float32BufferAttribute\(nearColors,3\)\)/);
    assert.match(sceneArt, /new T\.PointsMaterial\(\{color:0xffffff,map:glow,size:\.72\*pointSizeScale\*QUIET_COSMOS_STYLE\.nearHaloSizeScale,transparent:true,opacity:QUIET_COSMOS_STYLE\.nearHaloOpacityScale\*pointOpacityScale,blending:T\.AdditiveBlending,depthWrite:false,vertexColors:true\}\)/);
    assert.match(sceneArt, /vertexColors:quietSpatial/);
    assert.match(sceneArt, /if\(quietSpatial\)\{[\s\S]{0,600}new T\.Sprite\(new T\.SpriteMaterial\(\{map:glow,color:QUIET_COSMOS_STYLE\.centerGlowColor,transparent:true,opacity:QUIET_COSMOS_STYLE\.centerGlowOpacity,blending:T\.AdditiveBlending,depthWrite:false\}\)\)/);
    assert.match(sceneArt, /centerGlow\.scale\.set\(QUIET_COSMOS_STYLE\.centerGlowScale,QUIET_COSMOS_STYLE\.centerGlowScale\*QUIET_COSMOS_STYLE\.centerGlowAspect,1\)/);
    assert.match(sceneArt, /centerGlow\.position\.set\(0,QUIET_COSMOS_STYLE\.centerGlowOffsetY,QUIET_COSMOS_STYLE\.centerGlowDepth\)/);
    assert.match(cosmosStyle, /24 \+ Math\.pow\(normalized, QUIET_COSMOS_STYLE\.nearPointRadiusExponent\) \* 220/);
    assert.match(cosmosStyle, /95 \+ normalized \* 175/);
    assert.match(sceneArt, /const nearCount=quietSpatial\?QUIET_COSMOS_STYLE\.nearPointCount:300,farCount=quietSpatial\?QUIET_COSMOS_STYLE\.farPointCount:180/);
    // Keep the pre-existing Graph-only planar-ring fade for all other worlds/shapes.
    assert.match(canvas, /m\.opacity=spatialOn\?m\.userData\.origOpacity\*\.45:m\.userData\.origOpacity/);
  });

  it("layers bloom, particle continents and city trails over the scene", () => {
    assert.match(canvas, /createTunedBloomPass/);
    assert.match(canvas, /bloomTier/);
    assert.match(canvas, /bloomPass\.pass\.strength\*=1\.05/);
    assert.match(canvas, /bloomPass\.pass\.threshold=0\.45/);
    assert.match(canvas, /restOn\?\.09:\.14/);
    assert.match(canvas, /restOn\?\.015:\.03/);
    assert.match(canvas, /m\.userData\.origOpacity/);
    assert.match(canvas, /if\(!mesh\.isMesh\)return;/);
    assert.match(canvas, /if\(composer&&spatialRef\.current\)composer\.render\(\)/);
    assert.match(canvas, /createSpatialDust/);
    assert.match(canvas, /createSpatialCity/);
    assert.match(canvas, /createSpatialBrain/);
    assert.match(canvas, /brain\?\.sync\(/);
    assert.match(canvas, /dust\.sync\(/);
    assert.match(canvas, /city\.sync\(/);
    assert.match(canvas, /dust\+brain/);
    assert.match(canvas, /labelsBox\.current/);
    assert.match(canvas, /el\.addEventListener\("pointerover",over\)/);
    assert.match(canvas, /dataset\.spatialArt/);
    assert.match(canvas, /rebuildPostfx\(\)/);
  });

  it("lifts the shape picker so the p key opens the same menu", () => {
    assert.match(canvas, /setPickerOpen\(v=>!v\)/);
    assert.match(canvas, /pickerOpen=\{pickerOpen\}/);
    assert.match(hud, /pickerOpen: boolean/);
    assert.match(hud, /data-testid="sg-pick"/);
    assert.match(hud, /aria-controls="sg-shape-menu"/);
    assert.match(hud, /id="sg-shape-menu"/);
    assert.doesNotMatch(hud, /const \[pickerOpen/);
  });

  it("dismisses the picker accessibly and supports menu keyboard navigation", () => {
    assert.match(hud, /useEffect, useMemo, useRef/);
    assert.match(hud, /closest<HTMLElement>\("\.nexus-stage"\)/);
    assert.match(hud, /menu\.style\.maxHeight/);
    assert.match(hud, /window\.addEventListener\("resize", positionPickerMenu\)/);
    assert.match(hud, /window\.addEventListener\("scroll", positionPickerMenu, true\)/);
    assert.match(hud, /document\.addEventListener\("pointerdown", onPickerPointerDown\)/);
    assert.match(hud, /document\.addEventListener\("keydown", onPickerKeyDown\)/);
    for (const key of ["Escape", "Tab", "ArrowDown", "ArrowUp", "Home", "End"]) {
      assert.ok(hud.includes(`event.key === "${key}"`), `missing ${key} menu handling`);
    }
    assert.match(hud, /pickerTriggerRef\.current\?\.focus\(\)/);
    assert.match(hud, /tabIndex=\{shape === s \? 0 : -1\}/);
  });
});
