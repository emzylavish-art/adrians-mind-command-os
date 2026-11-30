/** Only explicitly requested, bounded native reads enter this path. No model-generated URL or write method. */
export type NativeRead = { connector: "notion" | "gmail" | "google_drive" | "google_calendar"; query: string };
export const nativeReadCommands = [
  "Search my Notion for PROJECT",
  "Search my Google Drive for FILE",
  "Search my Gmail for SUBJECT",
  "List my Google Calendar events",
] as const;

export function nativeReadRequest(raw: string): NativeRead | null {
  const text = raw.trim().replace(/[.!?]$/, "");
  if (!text || text.length > 400 || /[\r\n]/.test(text)) return null;
  const prefix = /^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i;
  const command = text.replace(prefix, "");
  const search = /^(?:search|find)(?: in)? (?:my |the )?(notion|google drive|gmail)(?: for| about) (.{1,200})$/i.exec(command);
  if (search) {
    const connector = { notion: "notion", "google drive": "google_drive", gmail: "gmail" }[search[1].toLowerCase()] as NativeRead["connector"];
    return { connector, query: search[2].trim() };
  }
  if (/^(?:list|show)(?: me)? (?:my |the )?(?:upcoming )?(?:google calendar events|calendar events|calendar appointments)$/i.test(command)) return { connector: "google_calendar", query: "" };
  if (/^(?:list|show)(?: me)? (?:my |the )?(?:google drive files|drive files)$/i.test(command)) return { connector: "google_drive", query: "" };
  if (/^(?:list|show)(?: me)? (?:my |the )?(?:gmail inbox|gmail messages|unread gmail messages)$/i.test(command)) return { connector: "gmail", query: /unread/i.test(command) ? "is:unread" : "in:inbox" };
  return null;
}
