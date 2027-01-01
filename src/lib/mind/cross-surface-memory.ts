import type { Workspace } from "./types.ts";

export interface CrossSurfaceMemoryItem {
  id: string;
  source: "chat" | "file" | "run" | "note";
  title: string;
  excerpt: string;
  updatedAt: string;
  refId: string;
}

export interface CrossSurfaceMemorySnapshot {
  items: CrossSurfaceMemoryItem[];
  counts: {
    chats: number;
    files: number;
    runs: number;
    total: number;
  };
  promptContext: string;
}

const MAX_PROMPT_CONTEXT_CHARS = 4000;

function scoreText(haystack: string, terms: string[]): number {
  if (!terms.length) return 1;
  const lower = haystack.toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (lower.includes(term)) score += 1;
  }
  return score;
}

function compact(text: string, maxLen = 220): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

export function buildCrossSurfaceMemorySnapshot(
  workspace: Partial<Workspace> | null | undefined,
  query = "",
  limit = 8,
): CrossSurfaceMemorySnapshot {
  const safeLimit = Math.max(1, Math.min(24, Math.floor(limit)));
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  const candidates: Array<{ item: CrossSurfaceMemoryItem; score: number; ts: number }> = [];
  const chats = Array.isArray(workspace?.chats)
    ? workspace.chats.filter((c) => c && !c.temporary && !c.archived)
    : [];
  const files = Array.isArray(workspace?.files) ? workspace.files.filter(Boolean) : [];
  const runs = Array.isArray(workspace?.runs) ? workspace.runs.filter(Boolean) : [];

  for (const chat of chats) {
    const lastMessages = Array.isArray(chat.messages) ? chat.messages.slice(-4) : [];
    const snippet = lastMessages.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`).join(" | ");
    const haystack = `${chat.title || ""} ${snippet}`;
    const score = scoreText(haystack, terms);
    if (score > 0) {
      const updatedAt = chat.updatedAt || "";
      candidates.push({
        score,
        ts: Date.parse(updatedAt) || 0,
        item: {
          id: `chat:${chat.id}`,
          source: "chat",
          title: chat.title || "Conversation",
          excerpt: compact(snippet || "Empty conversation", 220),
          updatedAt,
          refId: chat.id,
        },
      });
    }
  }

  for (const file of files) {
    const content = typeof file.text === "string" ? file.text : "";
    const haystack = `${file.name || ""} ${content}`;
    const score = scoreText(haystack, terms);
    if (score > 0) {
      const updatedAt = file.updatedAt || "";
      candidates.push({
        score,
        ts: Date.parse(updatedAt) || 0,
        item: {
          id: `file:${file.id}`,
          source: "file",
          title: file.name || "Attachment",
          excerpt: compact(content || file.original?.mime || "Saved file", 200),
          updatedAt,
          refId: file.id,
        },
      });
    }
  }

  for (const run of runs) {
    const detail = [run.goal, run.result, run.error].filter(Boolean).join(" — ");
    const score = scoreText(detail, terms);
    if (score > 0) {
      const updatedAt = run.updatedAt || "";
      candidates.push({
        score,
        ts: Date.parse(updatedAt) || 0,
        item: {
          id: `run:${run.id}`,
          source: "run",
          title: compact(run.goal || "Build / agent run", 80),
          excerpt: compact(`[${run.state}] ${run.result || run.error || run.goal || ""}`, 200),
          updatedAt,
          refId: run.id,
        },
      });
    }
  }

  candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.ts - a.ts));
  const items = candidates.slice(0, safeLimit).map((entry) => entry.item);

  const lines: string[] = [];
  let totalLen = 0;
  for (const item of items) {
    const line = `[${item.source.toUpperCase()}] ${item.title}: ${item.excerpt}`;
    if (totalLen + line.length + 1 > MAX_PROMPT_CONTEXT_CHARS) break;
    lines.push(line);
    totalLen += line.length + 1;
  }

  return {
    items,
    counts: {
      chats: chats.length,
      files: files.length,
      runs: runs.length,
      total: chats.length + files.length + runs.length,
    },
    promptContext: lines.join("\n"),
  };
}
