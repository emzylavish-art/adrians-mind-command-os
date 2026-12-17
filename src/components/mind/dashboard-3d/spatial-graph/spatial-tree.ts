/** Pure searchable grouping for the Spatial Graph's real workspace tree. */
export type SpatialTreeEntry = {
  id: string;
  name: string;
  kind: "world" | "record";
  world: string;
  count?: number;
};

export type SpatialTreeGroup = {
  folder: SpatialTreeEntry;
  notes: SpatialTreeEntry[];
  expanded: boolean;
  count: number;
};

export type SpatialTreeModel = {
  groups: SpatialTreeGroup[];
  orphanNotes: SpatialTreeEntry[];
  matchingNotes: SpatialTreeEntry[];
  matchingWorlds: string[];
};

const matches = (entry: SpatialTreeEntry, query: string) =>
  entry.name.toLocaleLowerCase().includes(query) || entry.world.toLocaleLowerCase().includes(query);

/**
 * Group actual record rows under their world folders, keeping the folders
 * searchable even when their children are collapsed. Search for a child
 * returns its parent folder; matching children are listed once expanded.
 */
export function spatialTreeModel(
  entries: readonly SpatialTreeEntry[],
  query: string,
  expandedWorlds: ReadonlySet<string>,
): SpatialTreeModel {
  const q = query.trim().toLocaleLowerCase();
  const folders = entries.filter((entry) => entry.kind === "world");
  const notes = entries.filter((entry) => entry.kind === "record");
  const notesByWorld = new Map<string, SpatialTreeEntry[]>();
  for (const note of notes) {
    const group = notesByWorld.get(note.world) ?? [];
    group.push(note);
    notesByWorld.set(note.world, group);
  }

  const matchingNotes = q ? notes.filter((note) => matches(note, q)) : notes;
  const matchingWorlds = [...new Set(matchingNotes.map((note) => note.world))];
  const groups: SpatialTreeGroup[] = [];
  for (const folder of folders) {
    const children = notesByWorld.get(folder.world) ?? [];
    const folderMatches = !q || matches(folder, q);
    const matchingChildren = q ? children.filter((note) => matches(note, q)) : children;
    if (q && !folderMatches && matchingChildren.length === 0) continue;
    const expanded = expandedWorlds.has(folder.world);
    groups.push({
      folder,
      notes: expanded ? (q && !folderMatches ? matchingChildren : children) : [],
      expanded,
      count: folder.count ?? children.length,
    });
  }

  const knownWorlds = new Set(folders.map((folder) => folder.world));
  const orphanNotes = notes.filter((note) => !knownWorlds.has(note.world) && (!q || matches(note, q)));
  return { groups, orphanNotes, matchingNotes, matchingWorlds };
}
