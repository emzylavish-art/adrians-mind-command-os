export type WorkerStatusSource = "local_schedule_worker" | "shared_persistent_worker";

export type WorkerFile = {
  running?: boolean;
  heartbeatAt?: string;
  lastPassAt?: string | null;
  /** Assigned by the server-side reader; never inferred from flags in a status file. */
  source?: WorkerStatusSource;
  /** Legacy local-file metadata. These values never establish worker provenance or readiness. */
  mode?: string;
  hosted?: boolean;
  localOnly?: boolean;
  owners?: number;
  ran?: number;
  failed?: number;
  skipped?: number;
  recovered?: number;
  passCount?: number;
  lastError?: string;
};

export type WorkerHealthSnapshot = {
  state: "offline" | "local" | "shared";
  source: WorkerStatusSource | "unknown";
  runtimeReady: boolean;
  configurationReadiness: "not_checked";
  serviceConnectivity: "not_checked";
  detail: string;
};

export function interpretWorkerHealth(file: WorkerFile | null, nowMs: number, staleMs: number): WorkerHealthSnapshot {
  const source: WorkerHealthSnapshot["source"] = file?.source === "local_schedule_worker" || file?.source === "shared_persistent_worker"
    ? file.source
    : "unknown";
  const dimensions = {
    source,
    configurationReadiness: "not_checked" as const,
    serviceConnectivity: "not_checked" as const,
  };

  if (!file || source === "unknown") {
    return {
      ...dimensions,
      state: "offline",
      runtimeReady: false,
      detail: "No trusted worker-heartbeat source is available. Runtime readiness is not established.",
    };
  }

  const kind = source === "local_schedule_worker" ? "local schedule-worker" : "shared-database persistent-worker";
  if (file.running !== true || typeof file.heartbeatAt !== "string") {
    return {
      ...dimensions,
      state: "offline",
      runtimeReady: false,
      detail: `No current ${kind} heartbeat is available. Runtime readiness is not established.`,
    };
  }

  const age = nowMs - Date.parse(file.heartbeatAt);
  if (!Number.isFinite(age) || age < -5_000 || age > staleMs) {
    return {
      ...dimensions,
      state: "offline",
      runtimeReady: false,
      detail: `The ${kind} heartbeat is stale or invalid. Runtime readiness is not established.`,
    };
  }

  if (source === "local_schedule_worker") {
    return {
      ...dimensions,
      state: "local",
      runtimeReady: true,
      detail: "A fresh local schedule-worker heartbeat confirms process liveness only.",
    };
  }

  return {
    ...dimensions,
    state: "shared",
    runtimeReady: true,
    detail: "A fresh shared-database heartbeat confirms persistent-agent worker liveness only; physical host location is not verified.",
  };
}
