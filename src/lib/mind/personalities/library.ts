import type { PreferenceStorage } from "../account-preferences.ts";
import { CONVERSATIONAL_PERSONALITIES, MAX_CUSTOM_PERSONALITY_CHARS, normalizeCustomPersonality } from "./index.ts";

export const STYLE_LIBRARY_KEY = "mind.style-library.v1";
export const MAX_SAVED_CUSTOM_STYLES = 500;

export type SavedCustomStyle = {
  id: string;
  name: string;
  description: string;
  category: string;
  personalityInstructions: string;
  behaviourInstructions: string;
  tone: string;
  responseDepth: "concise" | "balanced" | "detailed" | "comprehensive";
  technicalLevel: "beginner" | "intermediate" | "advanced" | "expert";
  keywords: string[];
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type StyleLibraryPreferences = {
  favorites: string[];
  recent: string[];
  customStyles: SavedCustomStyle[];
  customCategories: string[];
};

export const EMPTY_STYLE_LIBRARY: StyleLibraryPreferences = {
  favorites: [],
  recent: [],
  customStyles: [],
  customCategories: [],
};

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function text(value: unknown, max: number, fallback = "") {
  return typeof value === "string" ? value.trim().slice(0, max) : fallback;
}

function strings(value: unknown, maxItems: number, maxLength = 80): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === "string").map((item) => item.trim().slice(0, maxLength)).filter(Boolean))].slice(0, maxItems);
}

function normalizeCustomStyle(value: unknown): SavedCustomStyle | null {
  if (!record(value)) return null;
  const id = text(value.id, 100);
  const name = text(value.name, 80);
  const personalityInstructions = text(value.personalityInstructions, 800);
  if (!id || !name || !personalityInstructions) return null;
  const responseDepth = ["concise", "balanced", "detailed", "comprehensive"].includes(String(value.responseDepth))
    ? value.responseDepth as SavedCustomStyle["responseDepth"] : "balanced";
  const technicalLevel = ["beginner", "intermediate", "advanced", "expert"].includes(String(value.technicalLevel))
    ? value.technicalLevel as SavedCustomStyle["technicalLevel"] : "intermediate";
  const now = new Date().toISOString();
  const timestamp = (candidate: unknown, fallback: string) => {
    const parsed = text(candidate, 40);
    return parsed && Number.isFinite(Date.parse(parsed)) ? new Date(parsed).toISOString() : fallback;
  };
  return {
    id, name, description: text(value.description, 240), category: text(value.category, 50, "Custom"),
    personalityInstructions: normalizeCustomPersonality(personalityInstructions),
    behaviourInstructions: normalizeCustomPersonality(text(value.behaviourInstructions, 800)),
    tone: text(value.tone, 40, "custom"), responseDepth, technicalLevel,
    keywords: strings(value.keywords, 30), version: Number.isInteger(value.version) && Number(value.version) > 0 ? Number(value.version) : 1,
    createdAt: timestamp(value.createdAt, now), updatedAt: timestamp(value.updatedAt, now),
  };
}

export function normalizeStyleLibrary(value: unknown): StyleLibraryPreferences {
  if (!record(value)) return { ...EMPTY_STYLE_LIBRARY };
  const customStyles: SavedCustomStyle[] = [];
  const seenIds = new Set<string>();
  for (const candidate of Array.isArray(value.customStyles) ? value.customStyles : []) {
    const style = normalizeCustomStyle(candidate);
    if (!style || seenIds.has(style.id)) continue;
    seenIds.add(style.id);
    customStyles.push(style);
    if (customStyles.length >= MAX_SAVED_CUSTOM_STYLES) break;
  }
  const validIds = new Set([...CONVERSATIONAL_PERSONALITIES.map((profile) => profile.id), ...customStyles.map((style) => style.id)]);
  return {
    favorites: strings(value.favorites, 600).filter((id) => validIds.has(id)),
    recent: strings(value.recent, 30).filter((id) => validIds.has(id)),
    customStyles,
    customCategories: strings([...(Array.isArray(value.customCategories) ? value.customCategories : []), ...customStyles.map((style) => style.category)], 50, 50),
  };
}

export function readStyleLibrary(storage: Pick<PreferenceStorage, "getItem">): StyleLibraryPreferences {
  try {
    const raw = storage.getItem(STYLE_LIBRARY_KEY);
    return raw ? normalizeStyleLibrary(JSON.parse(raw)) : { ...EMPTY_STYLE_LIBRARY };
  } catch {
    return { ...EMPTY_STYLE_LIBRARY };
  }
}

export function writeStyleLibrary(storage: Pick<PreferenceStorage, "setItem">, value: unknown): boolean {
  try {
    storage.setItem(STYLE_LIBRARY_KEY, JSON.stringify(normalizeStyleLibrary(value)));
    return true;
  } catch {
    return false;
  }
}

export function toggleStyleFavorite(state: StyleLibraryPreferences, id: string): StyleLibraryPreferences {
  if (!id.trim()) return state;
  const favorites = state.favorites.includes(id)
    ? state.favorites.filter((item) => item !== id)
    : [...state.favorites, id].slice(-600);
  return { ...state, favorites };
}

export function rememberStyle(state: StyleLibraryPreferences, id: string): StyleLibraryPreferences {
  if (!id.trim()) return state;
  return { ...state, recent: [id, ...state.recent.filter((item) => item !== id)].slice(0, 30) };
}

export function saveCustomStyle(state: StyleLibraryPreferences, input: SavedCustomStyle): StyleLibraryPreferences {
  const normalized = normalizeCustomStyle(input);
  if (!normalized) return state;
  const exists = state.customStyles.some((style) => style.id === normalized.id);
  const now = new Date().toISOString();
  const customStyles = exists
    ? state.customStyles.map((style) => style.id === normalized.id ? { ...normalized, version: style.version + 1, createdAt: style.createdAt, updatedAt: now } : style)
    : [{ ...normalized, createdAt: normalized.createdAt || now, updatedAt: now }, ...state.customStyles].slice(0, MAX_SAVED_CUSTOM_STYLES);
  const customCategories = state.customCategories.includes(normalized.category) || !normalized.category
    ? state.customCategories
    : [...state.customCategories, normalized.category].slice(0, 50);
  return { ...state, customStyles, customCategories };
}

export function deleteCustomStyle(state: StyleLibraryPreferences, id: string): StyleLibraryPreferences {
  return {
    ...state,
    customStyles: state.customStyles.filter((style) => style.id !== id),
    favorites: state.favorites.filter((item) => item !== id),
    recent: state.recent.filter((item) => item !== id),
  };
}

export function customStyleInstructions(style: SavedCustomStyle): string {
  return [
    `Custom style: ${style.name}.`,
    style.personalityInstructions,
    style.behaviourInstructions ? `Task behaviour: ${style.behaviourInstructions}` : "",
    `Tone: ${style.tone}. Response depth: ${style.responseDepth}. Technical level: ${style.technicalLevel}.`,
    style.keywords.length ? `Style keywords: ${style.keywords.join(", ")}.` : "",
  ].filter(Boolean).join(" ").slice(0, MAX_CUSTOM_PERSONALITY_CHARS);
}
