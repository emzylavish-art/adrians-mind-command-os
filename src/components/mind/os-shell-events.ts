export const OPEN_COMMAND_PALETTE_EVENT = "adrian:open-command-palette";
export const NEXUS_JUMP_EVENT = "adrian:nexus-jump";

export function openOsCommandPalette(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OPEN_COMMAND_PALETTE_EVENT));
  }
}
