import type { NexusState } from "@/lib/mind/dashboard/nexus-data";

export function escapeSvgText(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildNexusBriefSvg(input: {
  world: string;
  evidence: Record<NexusState, number>;
  totalRecords: number;
  attentionCount: number;
  checkedAt: string;
}): string {
  const { world, evidence, totalRecords, attentionCount, checkedAt } = input;
  const rows: Array<[string, number, string]> = [
    ["Observed", evidence.observed, "#34d399"],
    ["Active", evidence.active, "#67e8f9"],
    ["Saved", evidence.saved, "#78a9ff"],
    ["Attention", evidence.attention, "#fbbf24"],
    ["Unavailable", evidence.unavailable, "#fb7185"],
    ["Unverified", evidence.unknown, "#94a3b8"],
  ];
  const barTotal = Math.max(1, rows.reduce((s, r) => s + r[1], 0));
  const bars = rows
    .map(([label, value, color], idx) => {
      const y = 175 + idx * 32;
      const width = Math.max(2, Math.round((value / barTotal) * 440));
      return `<text x="48" y="${y + 12}" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="12">${label}</text>
<rect x="170" y="${y}" width="440" height="14" rx="7" fill="#1e293b"/>
<rect x="170" y="${y}" width="${width}" height="14" rx="7" fill="${color}"/>
<text x="630" y="${y + 12}" fill="#f8fafc" font-family="ui-monospace, monospace" font-size="12" font-weight="700">${value}</text>`;
    })
    .join("\n");

  const safeTitle = escapeSvgText(world === "nexus" ? "Command Nexus Overview" : `${world} World`);
  const safeCheckedAt = escapeSvgText(checkedAt);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="760" height="420" viewBox="0 0 760 420">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#050814"/>
      <stop offset="55%" stop-color="#0c1328"/>
      <stop offset="100%" stop-color="#070a18"/>
    </linearGradient>
    <linearGradient id="rule" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#a78bfa"/>
    </linearGradient>
  </defs>
  <rect width="760" height="420" rx="22" fill="url(#bg)" stroke="#334155"/>
  <rect x="0" y="0" width="760" height="4" fill="url(#rule)"/>
  <text x="48" y="54" fill="#7dd3fc" font-family="ui-monospace, monospace" font-size="11" letter-spacing="2">ADRIAN'S MIND OS · COMMAND NEXUS BRIEF</text>
  <text x="48" y="92" fill="#f8fafc" font-family="system-ui, sans-serif" font-size="28" font-weight="700">${safeTitle}</text>
  <text x="48" y="122" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="12">Snapshot: ${safeCheckedAt} · Total Loaded: ${totalRecords} · Attention: ${attentionCount}</text>
  <line x1="48" y1="146" x2="712" y2="146" stroke="#1e293b"/>
  ${bars}
  <text x="48" y="388" fill="#64748b" font-family="ui-monospace, monospace" font-size="10">Evidence-honest snapshot · zero fabricated telemetry or synthetic uptime ratios</text>
</svg>`;
}

export function downloadNexusBriefSvg(input: {
  world: string;
  evidence: Record<NexusState, number>;
  totalRecords: number;
  attentionCount: number;
  checkedAt: string;
}): void {
  const svg = buildNexusBriefSvg(input);
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const safeSlug = input.world.replace(/[^a-z0-9_-]/gi, "-");
  const link = document.createElement("a");
  link.href = url;
  link.download = `adrian-nexus-${safeSlug}-${input.checkedAt.slice(0, 10)}.svg`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
