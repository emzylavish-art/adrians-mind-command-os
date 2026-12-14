/** Only explicitly requested, bounded native reads enter this path. No model-generated URL or write method. */
export type NativeRead = { connector: "notion" | "gmail" | "google_drive" | "google_calendar" | "youtube"; query: string };
export const nativeConnectorLabels: Record<NativeRead["connector"], string> = { notion: "Notion", gmail: "Gmail", google_drive: "Google Drive", google_calendar: "Google Calendar", youtube: "YouTube" };
export const nativeReadCommands = [
  "Search my Notion for PROJECT",
  "Search my Google Drive for FILE",
  "Search my Gmail for SUBJECT",
  "List my Google Calendar events",
  "List my YouTube channels",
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
  if (/^(?:list|show)(?: me)? (?:my |the )?(?:youtube channels?|youtube channel details)$/i.test(command)) return { connector: "youtube", query: "" };
  if (/^(?:list|show)(?: me)? (?:my |the )?(?:google drive files|drive files)$/i.test(command)) return { connector: "google_drive", query: "" };
  if (/^(?:list|show)(?: me)? (?:my |the )?(?:gmail inbox|gmail messages|unread gmail messages)$/i.test(command)) return { connector: "gmail", query: /unread/i.test(command) ? "is:unread" : "in:inbox" };
  return null;
}

/** Never silently switch to a different Notion workspace. A single available grant is unambiguous. */
export function selectNativeNotionWorkspace(requested: unknown, available: readonly {workspaceId?: string}[]): {ok:true;workspaceId:string}|{ok:false;error:string} {
 const ids=[...new Set(available.map(row=>row.workspaceId).filter((id):id is string=>typeof id==="string"&&!!id))];
 if(requested!==undefined&&requested!==null&&requested!=="") {
  if(typeof requested!=="string"||requested.length>160||!ids.includes(requested))return {ok:false,error:"The selected Notion workspace is no longer authorized. Choose the original workspace in Plugins."};
  return {ok:true,workspaceId:requested};
 }
 if(ids.length===1)return {ok:true,workspaceId:ids[0]};
 return {ok:false,error:ids.length?"More than one Notion workspace is connected. Select the intended workspace in this conversation first.":"No authorized Notion workspace is available. Connect Notion in Plugins."};
}
