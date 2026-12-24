/** Prevent duplicate Start-voice sessions from mic/shortcut spam. */

export type ListenGuard = {
  begin: () => boolean;
  end: (expectedGeneration?: number) => void;
  get busy(): boolean;
  get generation(): number;
};

export function createListenGuard(): ListenGuard {
  let busy = false;
  let generation = 0;
  return {
    begin() {
      if (busy) return false;
      busy = true;
      generation += 1;
      return true;
    },
    end(expectedGeneration?: number) {
      if (expectedGeneration !== undefined && expectedGeneration !== generation) return;
      busy = false;
    },
    get busy() {
      return busy;
    },
    get generation() {
      return generation;
    },
  };
}

export type ListenInvokeMode = "toggle" | "start" | "stop";

/**
 * Decide whether an invoke should start, stop, or ignore.
 * `start` never toggles off an in-flight mint/connect (PTT + reconnect race fix).
 */
export function resolveListenAction(
  mode: ListenInvokeMode,
  active: boolean,
): "start" | "stop" | "ignore" {
  if (mode === "stop" || (mode === "toggle" && active)) return "stop";
  if (mode === "start" && active) return "ignore";
  if (mode === "start" || mode === "toggle") return "start";
  return "ignore";
}
