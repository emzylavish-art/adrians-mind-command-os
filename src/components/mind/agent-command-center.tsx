import { CommandNexus, type NexusLocalBridge } from "./command-nexus";

/** Shared dashboard surface. The embedded shell supplies its existing local stop and workspace synchronization. */
export function AgentCommandCenter({ localBridge }: { localBridge?: NexusLocalBridge } = {}) {
  return (
    <div className="h-full min-h-0 overflow-y-auto bg-bg text-fg" data-testid="nexus-scroll">
      <CommandNexus localBridge={localBridge} />
    </div>
  );
}
