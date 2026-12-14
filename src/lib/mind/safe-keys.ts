/** Capability-scoped Safe Keys inventory. No provider credentials or secret values are represented here. */
export const SAFE_KEY_CAPABILITIES = [
  { id: "voice", name: "Voice" },
  { id: "chat", name: "Chat" },
  { id: "image", name: "Image" },
  { id: "video", name: "Video" },
  { id: "code", name: "Code" },
  { id: "gpt", name: "GPT" },
];

export function safeKeyStatus(
  capabilityId: string,
  configured: Record<string, boolean> = {},
): string {
  if (capabilityId === "gpt" || capabilityId === "chat") {
    return configured.openai
      ? "Configured — key hidden"
      : "Missing — OpenAI key is not configured";
  }
  return "Not connected — configuration unavailable";
}

/** Presence of one owner-key slot. A missing dedicated media key is not the same as no generation key. */
export function ownerKeyPresenceText(slot: { id: string; present: boolean }, modulePresent: boolean): string {
  if (slot.present) return "Configured";
  if (slot.id === "image" && modulePresent) return "Dedicated key missing. Image generation uses the module key.";
  if (slot.id === "video" && modulePresent) return "Dedicated key missing. Video generation uses the module key.";
  return "Missing";
}

/** Backward-compatible fallback when a caller has not selected a capability. */
export const SAFE_KEY_STATUS = "Not connected — configuration unavailable";
