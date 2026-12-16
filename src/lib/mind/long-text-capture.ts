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

export type LongTextStageResult =
  | { ok: true; file: LongTextFile; notice: string }
  | { ok: false; error: string };

export function stageLongTextPaste(text: string, hasExistingStage: boolean): LongTextStageResult {
  if (hasExistingStage) {
    return { ok: false, error: "A file is already staged. Send or remove it before capturing another long paste; the new paste remains in the composer." };
  }
  const captured = captureLongText(text);
  if (!captured.ok) return captured;
  return {
    ok: true,
    file: captured.file,
    notice: `Captured ${text.length.toLocaleString()} characters as ${captured.file.name}. The full text is preserved as a staged file; use TXT, PDF, Copy or Code to export it.`,
  };
}

export type LongTextExportResult = { ok: true; notice: string } | { ok: false; error: string };

export async function exportLongTextFile(file: LongTextFile, format: LongTextExportFormat): Promise<LongTextExportResult> {
  if (format === "copy" || format === "code") {
    const value = format === "code" ? asCodeBlock(file.text) : file.text;
    if (!navigator.clipboard?.writeText) return { ok: false, error: "Clipboard access is unavailable. Download the TXT file instead." };
    try {
      await navigator.clipboard.writeText(value);
      return { ok: true, notice: format === "code" ? "The complete text was copied inside a fenced code block." : "The complete text was copied." };
    } catch {
      return { ok: false, error: "Copy failed. The staged file is unchanged; download TXT or try again." };
    }
  }
  if (format === "pdf") {
    const preview = window.open("", "_blank");
    if (!preview) return { ok: false, error: "The PDF print window was blocked. Allow pop-ups and choose PDF again; the staged file is unchanged." };
    preview.opener = null;
    preview.document.open();
    preview.document.write(printableTextHtml(file.text, file.name));
    preview.document.close();
    preview.focus();
    preview.print();
    return { ok: true, notice: "PDF print dialog opened. Choose Save as PDF to create the document." };
  }
  const blob = new Blob([file.text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name.toLowerCase().endsWith(".txt") ? file.name : `${file.name}.txt`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { ok: true, notice: "The complete staged text was downloaded as TXT." };
}

export function captureAndStageLongTextPaste(
  text: string,
  currentFile: LongTextFile | null,
  setFile: (file: LongTextFile) => void,
  setError: (value: string | null) => void,
  setNotice: (value: string | null) => void,
): boolean {
  const result = stageLongTextPaste(text, Boolean(currentFile));
  if (!result.ok) {
    setError(result.error);
    return false;
  }
  setFile(result.file);
  setError(null);
  setNotice(result.notice);
  return true;
}

export async function exportStagedLongText(
  file: LongTextFile | null,
  format: LongTextExportFormat,
  setError: (value: string | null) => void,
  setNotice: (value: string | null) => void,
): Promise<void> {
  if (!file) return;
  const result = await exportLongTextFile(file, format);
  if (!result.ok) {
    setError(result.error);
    return;
  }
  setError(null);
  setNotice(result.notice);
}
