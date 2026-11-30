import { CommandNexus } from "./command-nexus";

/** Single dashboard surface. The previous painterly renderer is retained in source
 * for asset reuse and rollback, not exposed as a separate mode on this route. */
export function AgentCommandCenter() {
  return <div className="h-full overflow-y-auto bg-bg text-fg"><CommandNexus/></div>;
}
