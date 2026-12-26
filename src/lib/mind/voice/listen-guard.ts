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
  return Object.freeze({
    begin() {
      if (busy) return false;
      busy = true;
      if (!Number.isSafeInteger(generation) || generation < 0 || generation >= Number.MAX_SAFE_INTEGER) {
        generation = 0;
      }
      generation += 1;
      return true;
    },
    end(expectedGeneration?: number) {
      if (expectedGeneration !== undefined) {
        if (
          typeof expectedGeneration !== "number" ||
          !Number.isSafeInteger(expectedGeneration) ||
          expectedGeneration <= 0 ||
          expectedGeneration !== generation
        ) {
          return;
        }
      }
      if (!busy) return;
      busy = false;
    },
    get busy() {
      return busy;
    },
    get generation() {
      return generation;
    },
  });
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
  if (typeof mode !== "string") return "ignore";
  const isActive = active === true;
  if (mode === "stop" || (mode === "toggle" && isActive)) return "stop";
  if (mode === "start" && isActive) return "ignore";
  if (mode === "start" || mode === "toggle") return "start";
  return "ignore";
}
