import { createHash } from "node:crypto";
import { ADRIAN_OS_BUILDER_OUTPUT, ADRIAN_OS_BUILDER_VERSION } from "../../adrian-os-skill.ts";
export type BuilderInstructionReceipt = {
  id: "adrian-os-builder";
  version: string;
  sha256: string;
  characters: number;
  delivery: "attached_to_acp_prompt";
};
export function builderInstructions(prompt: string): { text: string; receipt: BuilderInstructionReceipt } {
  const fileSafety = [
    "Kimi file-write safety contract:",
    "- Before modifying an existing workspace file, read it with fs/read_text_file in this ACP session. The write tool requires the observed account generation from that read.",
    "- For a new file, confirm it is missing locally; the write tool also checks that account storage has no current file generation.",
    "- If a read reports that local bytes differ from the durable account revision, stop and reconcile. Do not overwrite either copy.",
    "- If a write reports an unknown account-store outcome, retry only with the same ACP request identity or reconcile the receipt. Never invent a new operation ID for the same write.",
    "- A replayed historical receipt is not permission to overwrite a newer local or account generation.",
  ].join("\\n");
  const text = `${ADRIAN_OS_BUILDER_OUTPUT}\\n\\n${fileSafety}\\n\\nCurrent task:\\n${prompt}`;
  return {
    text,
    receipt: { id: "adrian-os-builder", version: ADRIAN_OS_BUILDER_VERSION,
      sha256: createHash("sha256").update(text).digest("hex"),
      characters: text.length, delivery: "attached_to_acp_prompt" },
  };
}
