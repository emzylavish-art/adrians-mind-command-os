import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {describe,it} from "node:test";
const commandCenter=readFileSync(new URL("./agent-command-center.tsx",import.meta.url),"utf8");
const nexus=readFileSync(new URL("./command-nexus.tsx",import.meta.url),"utf8");
const status=readFileSync(new URL("./dashboard-3d/use-dashboard-status.ts",import.meta.url),"utf8");
const canvas=readFileSync(new URL("./dashboard-3d/nexus-canvas.tsx",import.meta.url),"utf8");
describe("unified dashboard live contract",()=>{
  it("mounts one Command Nexus rather than two competing renderers",()=>{
    assert.match(commandCenter,/<CommandNexus(?:\s|\/)/);assert.doesNotMatch(commandCenter,/Dashboard3D|UniverseScene/);
    assert.match(nexus,/<NexusCanvas/);assert.match(canvas,/onNodeClick/);assert.match(nexus,/data-testid="nexus-back"/);
  });
  it("uses current and owner-bound sources with refresh",()=>{
    assert.match(status,/fetch\("\/api\/mind\/dashboard\/status"/);assert.match(nexus,/\/api\/mind\/dashboard\/health/);assert.match(nexus,/value.ownerId!==ownerId/);
    assert.match(nexus,/NEXUS_REFRESH_MS/);assert.match(nexus,/BroadcastChannel/);
  });
});
