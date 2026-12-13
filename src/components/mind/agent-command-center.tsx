import type { Dispatch, SetStateAction } from "react";
import type { Workspace, ScheduleDiscoveryState } from "@/lib/mind/types";
import { CommandNexus, type NexusLocalBridge } from "./command-nexus";

/** Shared dashboard surface. The embedded shell supplies owner-scoped workspace synchronization. */
type Props = {
  localBridge?: NexusLocalBridge;
  scheduleDiscovery?: ScheduleDiscoveryState;
  setWorkspace?: Dispatch<SetStateAction<Workspace>>;
};

export function AgentCommandCenter({ localBridge, scheduleDiscovery, setWorkspace }: Props = {}) {
  return (
    <div className="h-full min-h-0 overflow-y-auto bg-bg text-fg" data-testid="nexus-scroll">
      <CommandNexus localBridge={localBridge} scheduleDiscovery={scheduleDiscovery} setWorkspace={setWorkspace} />
    </div>
  );
}
