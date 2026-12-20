import { decideComputerAction } from "../../lib/mind/computer-control.ts";

export type EvePairingStatus = "checking" | "paired" | "not_paired" | "unavailable";

export function evePairingStatus(ok: boolean, payload: unknown): EvePairingStatus {
  if (!ok || !payload || typeof payload !== "object" || !("card" in payload)) return "unavailable";
  const card = payload.card;
  if (!card || typeof card !== "object" || !("paired" in card) || typeof card.paired !== "boolean") return "unavailable";
  return card.paired ? "paired" : "not_paired";
}

export function eveComputerDecision(text: string, halted: boolean, pairing: EvePairingStatus) {
  const decision = decideComputerAction({ text, halted, paired: pairing === "paired", actor: "eve" });
  if ((pairing === "checking" || pairing === "unavailable") && decision.kind === "refused" &&
      decideComputerAction({ text, halted, paired: true, actor: "eve" }).kind === "proposal") {
    return { kind: "refused" as const, message: "Computer pairing status could not be confirmed. Nothing moved. Check the connection before requesting a computer action." };
  }
  return decision;
}
