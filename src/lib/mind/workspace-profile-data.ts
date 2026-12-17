export type WorkspaceProfile = {
  avatar?: string;
  name: string;
  handle: string;
  bio: string;
  location: string;
  language: string;
  timeZone: string;
  dateFormat: "MM/DD/YYYY" | "DD/MM/YYYY" | "YYYY-MM-DD";
  timeFormat: "12h" | "24h";
  shareBio: boolean;
  shareLocation: boolean;
  shareHandle: boolean;
  projects: string[];
};

export function defaultWorkspaceProfile(name: string): WorkspaceProfile {
  return {
    name,
    handle: "",
    bio: "",
    location: "",
    language: "en-US",
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    dateFormat: "MM/DD/YYYY",
    timeFormat: "12h",
    shareBio: false,
    shareLocation: false,
    shareHandle: false,
    projects: [],
  };
}

export function readWorkspaceProfile(raw: string | null, fallback: WorkspaceProfile): WorkspaceProfile {
  if (!raw) return fallback;
  try {
    const item: unknown = JSON.parse(raw);
    if (!item || typeof item !== "object" || Array.isArray(item)) return fallback;
    const value = item as Record<string, unknown>;
    if (typeof value.name !== "string" || !value.name.trim()) return fallback;
    let language = typeof value.language === "string" && value.language.length <= 35 ? value.language : fallback.language;
    try { Intl.getCanonicalLocales(language); } catch { language = fallback.language; }
    let timeZone = typeof value.timeZone === "string" && value.timeZone.length <= 80 ? value.timeZone : fallback.timeZone;
    try { new Intl.DateTimeFormat("en-US", { timeZone }); } catch { timeZone = fallback.timeZone; }
    return {
      avatar: typeof value.avatar === "string" && /^data:image\/(png|jpeg);base64,/.test(value.avatar) ? value.avatar : undefined,
      name: value.name.slice(0, 70),
      handle: typeof value.handle === "string" ? value.handle.slice(0, 40) : "",
      bio: typeof value.bio === "string" ? value.bio.slice(0, 280) : "",
      location: typeof value.location === "string" ? value.location.slice(0, 100) : "",
      language,
      timeZone,
      dateFormat: value.dateFormat === "DD/MM/YYYY" || value.dateFormat === "YYYY-MM-DD" ? value.dateFormat : "MM/DD/YYYY",
      timeFormat: value.timeFormat === "24h" ? "24h" : "12h",
      shareBio: value.shareBio === true,
      shareLocation: value.shareLocation === true,
      shareHandle: value.shareHandle === true,
      projects: Array.isArray(value.projects) ? value.projects.filter((id): id is string => typeof id === "string").slice(0, 100) : [],
    };
  } catch {
    return fallback;
  }
}

export function validateWorkspaceProfile(profile: WorkspaceProfile): string | undefined {
  if (!profile.name.trim()) return "Enter a display name.";
  if (profile.language) {
    try { Intl.getCanonicalLocales(profile.language); }
    catch { return "Enter a valid language tag, such as en-US."; }
  }
  try { new Intl.DateTimeFormat("en-US", { timeZone: profile.timeZone }); }
  catch { return "Enter a valid IANA time zone, such as America/New_York."; }
  return undefined;
}

export function formatProfileDate(dateKey: string, profile: WorkspaceProfile): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return dateKey;
  const [, year, month, day] = match;
  if (profile.dateFormat === "YYYY-MM-DD") return year + "-" + month + "-" + day;
  return profile.dateFormat === "DD/MM/YYYY" ? day + "/" + month + "/" + year : month + "/" + day + "/" + year;
}

export function formatProfileTime(value: Date, profile: WorkspaceProfile): string {
  return new Intl.DateTimeFormat(profile.language || "en-US", {
    timeZone: profile.timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: profile.timeFormat === "12h",
  }).format(value);
}
