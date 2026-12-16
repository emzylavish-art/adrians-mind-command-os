/** Pure, browser-safe hybrid lexical + trigram similarity retrieval with optional embedding fusion. */
export type HybridDocument = {
  id: string;
  text: string;
  title?: string;
  tags?: readonly string[];
  embedding?: readonly number[];
};

export type HybridResult = {
  id: string;
  score: number;
  bm25: number;
  trigramCosine: number;
  vectorScore: number | null;
  embeddingActive: boolean;
  matchedTerms: string[];
};

const STOP = new Set([
  "the", "and", "for", "that", "with", "this", "from", "are", "was", "were", "have", "has",
  "had", "not", "but", "you", "your", "into", "about", "what", "when", "where", "which", "will",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP.has(t));
}

function trigramCounts(text: string): Map<string, number> {
  const norm = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  const out = new Map<string, number>();
  if (norm.length < 3) return out;
  for (let i = 0; i <= norm.length - 3; i++) {
    const tri = norm.slice(i, i + 3);
    out.set(tri, (out.get(tri) ?? 0) + 1);
  }
  return out;
}

function cosineMap(a: Map<string, number>, b: Map<string, number>): number {
  if (!a.size || !b.size) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (const [k, v] of a) {
    magA += v * v;
    const bv = b.get(k);
    if (bv) dot += v * bv;
  }
  for (const v of b.values()) magB += v * v;
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom > 0 ? dot / denom : 0;
}

function cosineVector(a: readonly number[], b: readonly number[]): number | null {
  if (!a.length || a.length !== b.length) return null;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (!Number.isFinite(av) || !Number.isFinite(bv)) return null;
    dot += av * bv;
    magA += av * av;
    magB += bv * bv;
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom > 0 ? Math.max(-1, Math.min(1, dot / denom)) : null;
}

export function rankHybridDocuments(
  query: string,
  docs: readonly HybridDocument[],
  options: { limit?: number; queryEmbedding?: readonly number[] } = {},
): { engine: "hybrid-bm25-trigram-v1"; embeddingActive: boolean; results: HybridResult[] } {
  const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(100, Math.floor(options.limit ?? 12))) : 12;
  const qTokens = tokenize(query);
  const qTri = trigramCounts(query);
  const tokenizedDocs = docs.map((d) => {
    const body = [d.title ?? "", d.text, (d.tags ?? []).join(" ")].join(" ");
    const tokens = tokenize(body);
    const freq = new Map<string, number>();
    for (const t of tokens) freq.set(t, (freq.get(t) ?? 0) + 1);
    return { doc: d, body, tokens, freq };
  });

  const avgLen = tokenizedDocs.length
    ? tokenizedDocs.reduce((sum, d) => sum + d.tokens.length, 0) / tokenizedDocs.length
    : 1;
  const docFreq = new Map<string, number>();
  for (const d of tokenizedDocs) {
    for (const term of new Set(qTokens)) {
      if (d.freq.has(term)) docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
    }
  }

  const N = tokenizedDocs.length;
  const k1 = 1.2;
  const b = 0.75;
  let embeddingActive = false;

  const scored: HybridResult[] = tokenizedDocs.map(({ doc, body, tokens, freq }) => {
    let bm25 = 0;
    const matchedTerms: string[] = [];
    for (const term of new Set(qTokens)) {
      const tf = freq.get(term) ?? 0;
      if (!tf) continue;
      matchedTerms.push(term);
      const df = docFreq.get(term) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      bm25 += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (tokens.length / Math.max(1, avgLen)))));
    }
    const trigramCosine = cosineMap(qTri, trigramCounts(body));
    const vectorScore = options.queryEmbedding && doc.embedding ? cosineVector(options.queryEmbedding, doc.embedding) : null;
    if (vectorScore !== null) embeddingActive = true;

    const bm25Norm = Math.min(1, bm25 / Math.max(1, qTokens.length * 1.1));
    const score = vectorScore !== null
      ? Math.max(0, Math.min(1, vectorScore * 0.55 + bm25Norm * 0.30 + trigramCosine * 0.15))
      : Math.max(0, Math.min(1, bm25Norm * 0.65 + trigramCosine * 0.35));

    return {
      id: doc.id,
      score: Math.round(score * 1000) / 1000,
      bm25: Math.round(bm25 * 1000) / 1000,
      trigramCosine: Math.round(trigramCosine * 1000) / 1000,
      vectorScore: vectorScore === null ? null : Math.round(vectorScore * 1000) / 1000,
      embeddingActive: vectorScore !== null,
      matchedTerms,
    };
  });

  scored.sort((aRow, bRow) => bRow.score - aRow.score || aRow.id.localeCompare(bRow.id));
  return {
    engine: "hybrid-bm25-trigram-v1",
    embeddingActive,
    results: scored.filter((r) => r.score > 0).slice(0, limit),
  };
}

const MAX_DUPLICATE_SCAN = 250;

/** Find near-duplicate active memories so institutional truth stays crisp. */
export function findNearDuplicateMemories(
  docs: readonly HybridDocument[],
  threshold = 0.72,
): Array<{ aId: string; bId: string; similarity: number }> {
  const safeThreshold = Number.isFinite(threshold) ? Math.max(0.4, Math.min(0.99, threshold)) : 0.72;
  const tris = docs
    .slice(0, MAX_DUPLICATE_SCAN)
    .map((d) => ({ id: d.id, map: trigramCounts(d.text) }))
    .filter((entry) => entry.map.size > 0);
  const pairs: Array<{ aId: string; bId: string; similarity: number }> = [];
  for (let i = 0; i < tris.length; i++) {
    for (let j = i + 1; j < tris.length; j++) {
      const sim = cosineMap(tris[i]!.map, tris[j]!.map);
      if (sim >= safeThreshold) {
        pairs.push({ aId: tris[i]!.id, bId: tris[j]!.id, similarity: Math.round(sim * 1000) / 1000 });
      }
    }
  }
  return pairs
    .sort((a, b) => b.similarity - a.similarity || a.aId.localeCompare(b.aId) || a.bId.localeCompare(b.bId))
    .slice(0, 25);
}
