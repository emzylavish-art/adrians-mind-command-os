export type CustomStyleField =
  | "name" | "description" | "category" | "tone" | "responseDepth"
  | "technicalLevel" | "keywords" | "instructions";

export type CustomStyleDraft = {
  name: string;
  description: string;
  category: string;
  tone: string;
  responseDepth: string;
  technicalLevel: string;
  keywords: string;
  instructions: string;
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
};

const LIMITS: Record<CustomStyleField, number> = {
  name: 48, description: 72, category: 24, tone: 24,
  responseDepth: 24, technicalLevel: 24, keywords: 72, instructions: 430,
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
