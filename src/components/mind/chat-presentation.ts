/** Shared display values used by the conversation surface and command shell. */

export const PRODUCT_LOGO: Record<string, string> = {
  grok: "/brand/logos/grok.svg",
  openai: "/brand/logos/openai.svg",
  claude: "/brand/logos/claude.svg",
  gemini: "/brand/logos/gemini.svg",
  openrouter: "/brand/logos/openrouter.svg",
  vercel: "/brand/logos/vercel.svg",
  gmail: "/brand/logos/gmail.svg",
  notion: "/brand/logos/notion.svg",
  github: "/brand/logos/github.svg",
  mcp: "/brand/logos/mcp.svg",
  supabase: "/brand/logos/supabase.svg",
  drive: "/brand/logos/drive.svg",
  calendar: "/brand/logos/calendar.svg",
  slack: "/brand/logos/slack.svg",
  youtube: "/brand/logos/youtube.svg",
  docs: "/brand/logos/docs.svg",
};

export function stamp(iso: string) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

import {
  LONG_TEXT_PASTE_THRESHOLD,
  captureLongText,
  asCodeBlock,
  printableTextHtml,
  type LongTextExportFormat,
  type LongTextFile,
} from "@/lib/mind/long-text-capture";

export { LONG_TEXT_PASTE_THRESHOLD };
export type { LongTextExportFormat };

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

/** Apply the pure capture result to the active composer without losing its draft. */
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
