export const HOSTED_BUILD_STORAGE_ERROR = "Hosted Build storage is not writable. Pair a computer. Nothing was saved.";

const PATH_LEAK = /\/var\/task|ENOENT|EACCES|EROFS|EPERM|ENOTDIR|no such file or directory/i;

export function publicBuildReadError(body: unknown): string | null {
  if (!body || typeof body !== "object") return "Build storage could not be read. Nothing was listed.";
  const record = body as { ok?: unknown; error?: unknown };
  if (record.ok === false || typeof record.error === "string") {
    const message = typeof record.error === "string" ? record.error.trim() : "";
    if (!message || PATH_LEAK.test(message)) return HOSTED_BUILD_STORAGE_ERROR;
    return message;
  }
  return null;
}
