import { MAX_DOCUMENT_TEXT_CHARS } from "./knowledge-limits.ts";

export const LONG_TEXT_PASTE_THRESHOLD = 8_000;
export const MAX_CAPTURED_TEXT_CHARS = MAX_DOCUMENT_TEXT_CHARS;

export type LongTextExportFormat = "txt" | "pdf" | "copy" | "code";
export type LongTextFile = { name: string; text: string };
export type LongTextCapture =
  | { ok: true; file: LongTextFile }
  | { ok: false; error: string };

/** Preserve a long paste byte-for-byte as text; never trim or silently truncate it. */
export function captureLongText(text: string, at = new Date()): LongTextCapture {
  if (text.length <= LONG_TEXT_PASTE_THRESHOLD) {
    return { ok: false, error: "This paste is short enough to remain in the composer." };
  }
  if (!text.trim()) return { ok: false, error: "The pasted text is empty." };
  if (text.length > MAX_CAPTURED_TEXT_CHARS) {
    return { ok: false, error: `This paste exceeds the ${MAX_CAPTURED_TEXT_CHARS.toLocaleString()}-character local text-file limit. Nothing was truncated or captured.` };
  }
  const stamp = at.toISOString().replace(/[:.]/g, "-");
  return { ok: true, file: { name: `pasted-prompt-${stamp}.txt`, text } };
}

export function asCodeBlock(text: string): string {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Printable, selectable text. The browser's print dialog supplies the PDF writer. */
export function printableTextHtml(text: string, title: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
@page { size: A4; margin: 16mm; }
body { color: #111; font: 11pt/1.55 system-ui, sans-serif; }
h1 { font-size: 14pt; overflow-wrap: anywhere; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
</style>
</head>
<body><h1>${escapeHtml(title)}</h1><pre>${escapeHtml(text)}</pre></body>
</html>`;
}
