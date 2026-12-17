export type CustomStyleField =
  | "name" | "description" | "category" | "tone" | "responseDepth"
  | "technicalLevel" | "keywords" | "instructions" | "icon" | "accent";

export type CustomStyleDraft = {
  name: string;
  description: string;
  category: string;
  tone: string;
  responseDepth: string;
  technicalLevel: string;
  keywords: string;
  instructions: string;
  icon?: string;
  accent?: string;
};

const MARKER = "[[ADRIAN_CUSTOM_STYLE_V1]]";
export const DEFAULT_CUSTOM_STYLE: CustomStyleDraft = {
  name: "My Custom Style",
  description: "",
  category: "personal",
  tone: "direct",
  responseDepth: "balanced",
  technicalLevel: "advanced",
  keywords: "",
  instructions: "",
  icon: "sparkles",
  accent: "blue",
};

export const CUSTOM_STYLE_ICONS = ["sparkles", "shield", "code", "brain", "pen", "compass", "terminal", "book-open"] as const;
export const CUSTOM_STYLE_ACCENTS = ["blue", "violet", "amber", "green", "rose", "cyan"] as const;
const LIMITS: Record<CustomStyleField, number> = {
  name: 48, description: 72, category: 24, tone: 24,
  responseDepth: 24, technicalLevel: 24, keywords: 72, instructions: 430, icon: 24, accent: 24,
};

function clean(value: unknown, limit: number): string {
  return typeof value === "string"
    ? value.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().slice(0, limit)
    : "";
}

export function parseCustomStyle(value: string): CustomStyleDraft {
  if (!value.startsWith(MARKER + "\n")) {
    return { ...DEFAULT_CUSTOM_STYLE, instructions: value.slice(0, LIMITS.instructions) };
  }
  const fields = { ...DEFAULT_CUSTOM_STYLE };
  let inInstructions = false;
  const instructionLines: string[] = [];
  for (const line of value.slice(MARKER.length + 1).split("\n")) {
    if (line === "Instructions:") { inInstructions = true; continue; }
    if (inInstructions) { instructionLines.push(line); continue; }
    const split = line.indexOf(": ");
    if (split < 0) continue;
    const key = line.slice(0, split);
    const content = line.slice(split + 2);
    if (key === "Name") fields.name = clean(content, LIMITS.name);
    else if (key === "Description") fields.description = clean(content, LIMITS.description);
    else if (key === "Category") fields.category = clean(content, LIMITS.category);
    else if (key === "Tone") fields.tone = clean(content, LIMITS.tone);
    else if (key === "Response depth") fields.responseDepth = clean(content, LIMITS.responseDepth);
    else if (key === "Technical level") fields.technicalLevel = clean(content, LIMITS.technicalLevel);
    else if (key === "Keywords") fields.keywords = clean(content, LIMITS.keywords);
    else if (key === "Icon") fields.icon = clean(content, LIMITS.icon);
    else if (key === "Accent colour") fields.accent = clean(content, LIMITS.accent);
  }
  fields.instructions = clean(instructionLines.join("\n"), LIMITS.instructions);
  return fields;
}

export function formatCustomStyle(input: CustomStyleDraft): string {
  const value = {
    name: clean(input.name, LIMITS.name) || DEFAULT_CUSTOM_STYLE.name,
    description: clean(input.description, LIMITS.description),
    category: clean(input.category, LIMITS.category) || DEFAULT_CUSTOM_STYLE.category,
    tone: clean(input.tone, LIMITS.tone) || DEFAULT_CUSTOM_STYLE.tone,
    responseDepth: clean(input.responseDepth, LIMITS.responseDepth) || DEFAULT_CUSTOM_STYLE.responseDepth,
    technicalLevel: clean(input.technicalLevel, LIMITS.technicalLevel) || DEFAULT_CUSTOM_STYLE.technicalLevel,
    keywords: clean(input.keywords, LIMITS.keywords),
    instructions: clean(input.instructions, LIMITS.instructions),
    icon: CUSTOM_STYLE_ICONS.includes(clean(input.icon, LIMITS.icon) as typeof CUSTOM_STYLE_ICONS[number]) ? clean(input.icon, LIMITS.icon) : DEFAULT_CUSTOM_STYLE.icon,
    accent: CUSTOM_STYLE_ACCENTS.includes(clean(input.accent, LIMITS.accent) as typeof CUSTOM_STYLE_ACCENTS[number]) ? clean(input.accent, LIMITS.accent) : DEFAULT_CUSTOM_STYLE.accent,
  };
  const formatted = [
    MARKER,
    "Name: " + value.name,
    "Description: " + value.description,
    "Category: " + value.category,
    "Tone: " + value.tone,
    "Response depth: " + value.responseDepth,
    "Technical level: " + value.technicalLevel,
    "Keywords: " + value.keywords,
    "Icon: " + value.icon,
    "Accent colour: " + value.accent,
    "Instructions:",
    value.instructions,
  ].join("\n");
  return formatted.slice(0, 800);
}

export function updateCustomStyle(value: string, field: CustomStyleField, next: string): string {
  const current = parseCustomStyle(value);
  current[field] = clean(next, LIMITS[field]);
  return formatCustomStyle(current);
}
