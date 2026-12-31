import { getBearerToken } from "@/lib/auth/client";

export async function shareRequest(body?: object) {
  const bearer = getBearerToken();
  const response = await fetch("/api/mind/shared-chats", {
    method: body ? "POST" : "GET", cache: "no-store", credentials: "same-origin",
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(bearer ? { authorization: "Bearer " + bearer } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => null);
  const record = data && typeof data === "object" ? data as Record<string, unknown> : null;
  if (!response.ok || !record) {
    throw Error(typeof record?.error === "string" && record.error.trim() ? record.error : "The shared link request could not be confirmed.");
  }
  return record;
}
