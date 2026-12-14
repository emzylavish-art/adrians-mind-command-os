import { decide, type Autonomy } from "./policy.ts";
import type { Workspace } from "./types.ts";

export const LOCAL_TOOLS = ["search_notes", "list_chats", "list_projects", "search_files", "list_project_tasks"] as const;
export type LocalTool = (typeof LOCAL_TOOLS)[number];

export type LocalStep = { id: string; tool: LocalTool; query?: string };
export type LocalRecord = { kind: "memory" | "project" | "chat" | "file" | "task"; id: string; title?: string; text?: string; projectId: string | null; source?: string; updatedAt?: string; scope?: string; status?: "todo" | "doing" | "done" };
export type LocalResult = { stepId: string; tool: LocalTool; ok: boolean; output: string; error?: string; records: LocalRecord[] };

function one(ws: Workspace, step: LocalStep): { ok: true; output: string; records: LocalRecord[] } | { ok: false; error: string } {
  if (step.tool === "list_projects") {
    const records: LocalRecord[] = ws.projects.map((project) => ({ kind: "project", id: project.id, title: project.name, text: project.description, projectId: project.id }));
    return { ok: true, output: records.length ? records.map((row) => `${row.title} [${row.id}]`).join(", ") : "No projects.", records };
  }
  if (step.tool === "list_project_tasks") {
    const query = (step.query ?? "").trim().toLocaleLowerCase();
    const projects = ws.projects.filter((project) => !project.archived &&
      (!query || project.name.toLocaleLowerCase().includes(query) || (project.tasks ?? []).some((task) => task.title.toLocaleLowerCase().includes(query))));
    const records: LocalRecord[] = projects.flatMap((project) =>
      (project.tasks ?? []).filter((task) => !query || project.name.toLocaleLowerCase().includes(query) || task.title.toLocaleLowerCase().includes(query)).map((task) => ({
        kind: "task" as const,
        id: task.id,
        title: task.title,
        text: `${project.name} · ${task.status}`,
        projectId: project.id,
        updatedAt: task.updatedAt,
        status: task.status,
      })),
    ).slice(0, 40);
    const output = records.length
      ? records.map((task) => {
          const project = projects.find((item) => item.id === task.projectId);
          return `[${project?.name ?? "Project"}] ${task.title} — ${task.status}`;
        }).join("\n")
      : projects.length ? "No tasks in the accessible projects." : query ? "No accessible project matched that name." : "No accessible projects.";
    return { ok: true, output, records };
  }
  if (step.tool === "list_chats") {
    const records: LocalRecord[] = ws.chats.filter((chat) => !chat.archived && !chat.temporary).map((chat) => ({ kind: "chat", id: chat.id, title: chat.title, projectId: chat.projectId, updatedAt: chat.updatedAt }));
    return { ok: true, output: records.length ? records.map((row) => `${row.title} [${row.id}]`).join(", ") : "No chats.", records };
  }
  if (step.tool === "search_notes") {
    const query = (step.query ?? "").trim().toLowerCase();
    if (!query) return { ok: false, error: "Search needs a word." };
    const hits = ws.memories.filter((note) => !note.archived && note.text.toLowerCase().includes(query));
    const records: LocalRecord[] = hits.map((note) => ({ kind: "memory", id: note.id, text: note.text, projectId: note.projectId, source: note.source, updatedAt: note.updatedAt, scope: note.scope }));
    return { ok: true, output: records.length ? records.map((note) => `[${note.id} · ${note.scope} · ${note.source || "source unknown"} · ${note.updatedAt || "date unknown"}] ${note.text}`).join("\n") + (records.length > 1 ? "\nThese are separate saved records; disagreement has not been resolved." : "") : "No matching notes.", records };
  }
  if (step.tool === "search_files") {
    const query = (step.query ?? "").trim().toLowerCase();
    if (!query) return { ok: false, error: "File search needs a word or phrase." };
    const hits = ws.files.filter((file) => !file.archived && !file.retrievalDisabled && (file.name.toLowerCase().includes(query) || file.text.toLowerCase().includes(query))).slice(0, 5);
    const records: LocalRecord[] = hits.map((file) => {
      const matchAt = file.text.toLowerCase().indexOf(query);
      const start = matchAt < 0 ? 0 : Math.max(0, matchAt - 500);
      const excerpt = file.text.slice(start, start + 1600);
      return { kind: "file", id: file.id, title: file.name, text: excerpt, projectId: file.projectId, updatedAt: file.updatedAt ?? file.createdAt, source: file.partial ? "document excerpt · partial extraction" : "document excerpt" };
    });
    const output = records.length ? records.map((file) => "[" + file.title + " · " + file.id + (file.source?.includes("partial extraction") ? " · PARTIAL EXTRACTION" : "") + "] " + (file.text ?? "")).join("\n\n") : "No matching accessible documents.";
    return { ok: true, output, records };
  }
  return { ok: false, error: "That tool is not available." };
}

export function runLocalPlan(
  ws: Workspace,
  steps: LocalStep[],
  input: { autonomy: Autonomy; halted: boolean; tokens: Record<string, string | null> },
): { ok: boolean; lines: string[]; results: LocalResult[] } {
  const lines: string[] = [];
  const results: LocalResult[] = [];
  for (const step of steps) {
    if (ws.toolPermissions?.[step.tool] === false) {
      lines.push(`${step.tool}: this tool is turned off for the workspace. Nothing was read.`);
      results.push({ stepId: step.id, tool: step.tool, ok: false, output: "", error: "Tool disabled", records: [] });
      return { ok: false, lines, results };
    }
    const decision = decide({
      autonomy: input.autonomy,
      kind: "lookup",
      halted: input.halted,
      approvalToken: input.tokens[step.id] ?? null,
      expectedToken: `approve:${step.id}`,
    });
    if (decision.decision !== "allow") {
      lines.push(`${step.tool}: ${decision.reason}`);
      results.push({ stepId: step.id, tool: step.tool, ok: false, output: "", error: decision.reason, records: [] });
      return { ok: false, lines, results };
    }
    const result = one(ws, step);
    lines.push(result.ok ? `${step.tool}: ${result.output}` : `${step.tool}: ${result.error}`);
    results.push(result.ok ? { stepId: step.id, tool: step.tool, ok: true, output: result.output, records: result.records } : { stepId: step.id, tool: step.tool, ok: false, output: "", error: result.error, records: [] });
    if (!result.ok) return { ok: false, lines, results };
  }
  return { ok: true, lines, results };
}
