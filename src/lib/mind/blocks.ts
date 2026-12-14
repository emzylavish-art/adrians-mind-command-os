export type Block = { kind: "text"; text: string } | { kind: "code"; lang: string; code: string };

/** Keep unfinished and completed Markdown fences readable without interpreting code as markup. */
export function splitBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  const fences = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/gm;
  let position = 0;
  let open: { marker: string; lang: string } | null = null;
  for (const match of source.matchAll(fences)) {
    const marker = match[1];
    const info = match[2].trim();
    if (open) {
      if (marker[0] !== open.marker[0] || marker.length < open.marker.length || info) continue;
      blocks.push({ kind: "code", lang: open.lang, code: source.slice(position, match.index).replace(/\r?\n$/, "") });
      open = null;
    } else {
      if (marker[0] === "`" && info.includes("`")) continue;
      if (position < match.index) blocks.push({ kind: "text", text: source.slice(position, match.index) });
      open = { marker, lang: info.split(/\s+/)[0].slice(0, 24) };
    }
    position = match.index + match[0].length;
    if (open && source[position] === "\n") position++;
  }
  if (open) blocks.push({ kind: "code", lang: open.lang, code: source.slice(position) });
  else if (position < source.length) blocks.push({ kind: "text", text: source.slice(position) });
  return blocks;
}
