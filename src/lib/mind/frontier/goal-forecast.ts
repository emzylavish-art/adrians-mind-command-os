import type { Workspace } from "../types.ts";

export type ProjectVelocityForecast = {
  projectId: string;
  projectName: string;
  windowDays: number;
  completedInWindow: number;
  remainingTasks: number;
  velocityPerWeek: number | null;
  confidence: "observed" | "insufficient_data";
  etaDaysLow: number | null;
  etaDaysHigh: number | null;
  summary: string;
};

/** Honest velocity-based milestone forecasting — withholds ETAs when fewer than 2 tasks finished in window. */
export function forecastProjectMilestones(
  ws: Workspace,
  options: { now?: string; windowDays?: number } = {},
): ProjectVelocityForecast[] {
  const parsed = options.now ? Date.parse(options.now) : Date.now();
  const nowMs = Number.isFinite(parsed) ? parsed : Date.now();
  const windowDays = Number.isFinite(options.windowDays) ? Math.max(7, Math.min(90, Math.floor(options.windowDays ?? 14))) : 14;
  const cutoffMs = nowMs - windowDays * 86_400_000;

  return ws.projects.map((project) => {
    const tasks = project.tasks ?? [];
    const remainingTasks = tasks.filter((t) => t.status !== "done").length;
    const completedInWindow = tasks.filter((t) => {
      if (t.status !== "done") return false;
      const ms = Date.parse(t.updatedAt);
      return Number.isFinite(ms) && ms >= cutoffMs && ms <= nowMs;
    }).length;

    if (remainingTasks === 0) {
      return {
        projectId: project.id,
        projectName: project.name,
        windowDays,
        completedInWindow,
        remainingTasks: 0,
        velocityPerWeek: Math.round((completedInWindow / windowDays) * 7 * 10) / 10,
        confidence: "observed",
        etaDaysLow: 0,
        etaDaysHigh: 0,
        summary: "All recorded tasks are complete.",
      };
    }

    if (completedInWindow < 2) {
      return {
        projectId: project.id,
        projectName: project.name,
        windowDays,
        completedInWindow,
        remainingTasks,
        velocityPerWeek: null,
        confidence: "insufficient_data",
        etaDaysLow: null,
        etaDaysHigh: null,
        summary: `Need ≥2 completed tasks in the last ${windowDays}d to project an ETA (${completedInWindow} observed).`,
      };
    }

    const tasksPerDay = completedInWindow / windowDays;
    const velocityPerWeek = Math.round(tasksPerDay * 7 * 10) / 10;
    const baseDays = remainingTasks / tasksPerDay;
    const etaDaysLow = Math.max(1, Math.floor(baseDays * 0.8));
    const etaDaysHigh = Math.max(etaDaysLow + 1, Math.ceil(baseDays * 1.35));

    return {
      projectId: project.id,
      projectName: project.name,
      windowDays,
      completedInWindow,
      remainingTasks,
      velocityPerWeek,
      confidence: "observed",
      etaDaysLow,
      etaDaysHigh,
      summary: `At ${velocityPerWeek} tasks/wk, ${remainingTasks} remaining ≈ ${etaDaysLow}–${etaDaysHigh} days.`,
    };
  });
}
