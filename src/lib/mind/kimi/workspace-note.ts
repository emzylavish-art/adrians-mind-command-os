export type WorkspaceListResult = { ok?: boolean; files?: unknown; truncated?: boolean; error?: unknown };
export type WorkspaceGitResult = { ok?: boolean; branch?: unknown; status?: unknown; error?: unknown };

const PATH_LEAK = /\/var\/task|ENOENT|EACCES|EROFS|no such file or directory/i;

function visibleError(value: unknown, fallback: string): string {
  const message = typeof value === "string" ? value.trim() : "";
  if (!message || PATH_LEAK.test(message)) return fallback;
  return message;
}

export function workspaceStatusNote(listed: WorkspaceListResult, git: WorkspaceGitResult): string {
  if (git.ok) {
    const count = Array.isArray(listed.files) ? Math.min(listed.files.length, 200) : 0;
    const branch = typeof git.branch === "string" && git.branch ? git.branch : "no branch";
    return `${count} files indexed${listed.truncated === true ? ". The workspace is larger than 200 files, so the rest were not loaded" : ", capped at 200"}. Branch ${branch}.`;
  }
  if (listed.ok) {
    return visibleError(git.error, "Git status is unavailable. The file list was read. Discussion-only mode is still available.");
  }
  return visibleError(listed.error, "Build could not list the workspace. Discussion-only mode is still available.");
}
