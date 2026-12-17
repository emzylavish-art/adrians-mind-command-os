import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { spatialTreeModel, type SpatialTreeEntry } from "./spatial-tree.ts";

const entries: SpatialTreeEntry[] = [
  { id: "agents", name: "Agents", kind: "world", world: "agents", count: 2 },
  { id: "knowledge", name: "Knowledge", kind: "world", world: "knowledge", count: 1 },
  { id: "agent:a", name: "Research helper", kind: "record", world: "agents" },
  { id: "agent:b", name: "Writing helper", kind: "record", world: "agents" },
  { id: "project:p", name: "Field notes", kind: "record", world: "knowledge" },
  { id: "external:x", name: "Unclassified record", kind: "record", world: "other" },
];

describe("spatial workspace tree", () => {
  it("groups only real records under folders and respects disclosure state", () => {
    const closed = spatialTreeModel(entries, "", new Set());
    assert.equal(closed.groups.length, 2);
    assert.deepEqual(closed.groups[0]?.notes, []);
    assert.equal(closed.groups[0]?.count, 2, "use the recorded folder total");
    assert.deepEqual(closed.orphanNotes.map((note) => note.id), ["external:x"]);

    const open = spatialTreeModel(entries, "", new Set(["agents"]));
    assert.deepEqual(open.groups[0]?.notes.map((note) => note.id), ["agent:a", "agent:b"]);
    assert.equal(open.groups[0]?.expanded, true);
  });

  it("search returns the matching folder and matching child without fabricating rows", () => {
    const model = spatialTreeModel(entries, "writing", new Set());
    assert.deepEqual(model.groups.map((group) => group.folder.id), ["agents"]);
    assert.deepEqual(model.groups[0]?.notes, [], "collapsed folder stays collapsed until the UI expands it");
    assert.deepEqual(model.matchingNotes.map((note) => note.id), ["agent:b"]);
    assert.deepEqual(model.matchingWorlds, ["agents"]);
  });

  it("a folder-name query can reveal that folder while preserving its real count", () => {
    const model = spatialTreeModel(entries, "knowledge", new Set(["knowledge"]));
    assert.equal(model.groups.length, 1);
    assert.equal(model.groups[0]?.folder.id, "knowledge");
    assert.deepEqual(model.groups[0]?.notes.map((note) => note.id), ["project:p"]);
    assert.equal(model.groups[0]?.count, 1);
  });
});
