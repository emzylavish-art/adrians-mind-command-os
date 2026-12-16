import { redactSecrets } from "../frontier-2031.ts";
import type { Workspace } from "../types.ts";

export type ContradictionAlert = {
  id: string;
  severity: "warn" | "info";
  polarityPair: string;
  sharedTerms: string[];
  a: { id: string; kind: "memory" | "file"; excerpt: string };
  b: { id: string; kind: "memory" | "file"; excerpt: string };
  resolutionHint: string;
};

const STOP = new Set([
  "the", "and", "for", "that", "with", "this", "from", "are", "was", "were", "will", "should",
  "have", "has", "not", "never", "always", "use", "avoid", "enable", "disable", "allow", "block",
  "before", "after", "only", "when", "keep", "drop", "must", "can", "into", "about", "every",
]);

const POLARITY_RULES: Array<{ label: string; pos: RegExp; neg: RegExp }> = [
  { label: "enable vs disable", pos: /\b(enable|enabled|turn on|keep on|activate)\b/i, neg: /\b(disable|disabled|turn off|deactivate)\b/i },
  { label: "always vs never", pos: /\b(always|must always|require)\b/i, neg: /\b(never|must never|forbid|prohibit)\b/i },
  { label: "use vs avoid", pos: /\b(prefer|use|adopt|standardize on)\b/i, neg: /\b(avoid|do not use|don't use|deprecate|remove)\b/i },
  { label: "allow vs block", pos: /\b(allow|permit|approve)\b/i, neg: /\b(block|deny|reject|disallow)\b/i },
];

function entityTerms(text: string): Set<string> {
  const out = new Set<string>();
  for (const token of text.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/)) {
    if (token.length >= 4 && !STOP.has(token)) out.add(token);
  }
  return out;
}

const MAX_CONTRADICTION_SCAN = 200;

/** Detect likely contradictory rules/facts across active memories and workspace text notes. */
export function detectWorkspaceContradictions(ws: Workspace, limit = 16): ContradictionAlert[] {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 16;
  const items: Array<{ id: string; kind: "memory" | "file"; text: string; terms: Set<string> }> = [];
  for (const m of ws.memories) {
    if (items.length >= MAX_CONTRADICTION_SCAN) break;
    if (m.archived || !m.text.trim()) continue;
    items.push({ id: m.id, kind: "memory", text: m.text, terms: entityTerms(m.text) });
  }
  for (const f of ws.files) {
    if (items.length >= MAX_CONTRADICTION_SCAN) break;
    const content = f.text?.trim();
    if (!content) continue;
    items.push({ id: f.id, kind: "file", text: `${f.name} ${content.slice(0, 600)}`, terms: entityTerms(`${f.name} ${content.slice(0, 600)}`) });
  }

  const alerts: ContradictionAlert[] = [];
  for (let i = 0; i < items.length && alerts.length < safeLimit; i++) {
    for (let j = i + 1; j < items.length && alerts.length < safeLimit; j++) {
      const a = items[i]!;
      const b = items[j]!;
      const shared: string[] = [];
      for (const term of a.terms) {
        if (b.terms.has(term)) shared.push(term);
      }
      if (shared.length < 2) continue;
      shared.sort((x, y) => x.localeCompare(y));

      for (const rule of POLARITY_RULES) {
        const aPos = rule.pos.test(a.text);
        const aNeg = rule.neg.test(a.text);
        const bPos = rule.pos.test(b.text);
        const bNeg = rule.neg.test(b.text);
        if ((aPos && !aNeg && bNeg && !bPos) || (aNeg && !aPos && bPos && !bNeg)) {
          alerts.push({
            id: `conflict:${a.id}:${b.id}:${rule.label.replace(/\s+/g, "-")}`,
            severity: a.kind === "memory" && b.kind === "memory" ? "warn" : "info",
            polarityPair: rule.label,
            sharedTerms: shared.slice(0, 5),
            a: { id: a.id, kind: a.kind, excerpt: redactSecrets(a.text).slice(0, 140) },
            b: { id: b.id, kind: b.kind, excerpt: redactSecrets(b.text).slice(0, 140) },
            resolutionHint: "Confirm which rule is current and archive or supersede the stale entry.",
          });
          break;
        }
      }
    }
  }
  return alerts;
}
