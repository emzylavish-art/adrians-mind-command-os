import { useState } from "react";
import { getBearerToken } from "@/lib/auth/client";

type SpineItem = {
  id?: string;
  source?: string;
  title?: string;
  snippet?: string;
};

/**
 * Connects Adrian Build to the shared cross-surface memory spine (Chat, Speak,
 * Files, and prior Build/agent runs) via `/api/mind/memory-spine`.
 */
export function BuildMemorySpine({
  query,
  onInsert,
}: {
  query: string;
  onInsert: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState("Pull context from Chat, Speak, Files, and previous Build runs.");
  const [items, setItems] = useState<SpineItem[]>([]);

  async function recall() {
    setLoading(true);
    try {
      const token = getBearerToken();
      const q = query.trim().slice(0, 120);
      const res = await fetch(`/api/mind/memory-spine?limit=5&q=${encodeURIComponent(q)}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      if (res.status === 401) {
        setItems([]);
        setStatus("Sign in to recall shared memory from Chat, Speak, and Files.");
        return;
      }
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        items?: SpineItem[];
        error?: string;
      } | null;
      if (!res.ok || data?.ok !== true) {
        setStatus(data?.error || `Shared memory unavailable (HTTP ${res.status}).`);
        return;
      }
      const rows = Array.isArray(data.items) ? data.items : [];
      setItems(rows);
      setStatus(rows.length > 0 ? `Loaded ${rows.length} shared context item${rows.length === 1 ? "" : "s"}.` : "No matching shared memories yet.");
    } catch {
      setStatus("Shared memory recall failed. Retry when online.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <details
      className="rounded-panel border border-line p-2.5 text-xs"
      data-testid="build-memory-spine"
      open={open}
      onToggle={(event) => {
        const nextOpen = event.currentTarget.open;
        setOpen(nextOpen);
        if (nextOpen && items.length === 0 && !loading) {
          void recall();
        }
      }}
    >
      <summary className="flex min-h-9 cursor-pointer items-center justify-between gap-2 font-medium">
        <span>Shared memory spine (Chat · Speak · Files · Runs)</span>
      </summary>
      <div className="mt-2 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-muted" role="status">{status}</p>
          <button
            type="button"
            className="min-h-9 rounded-panel border border-line px-2.5 font-medium"
            disabled={loading}
            data-testid="build-memory-refresh"
            onClick={() => void recall()}
          >
            {loading ? "Recalling…" : "Refresh memory"}
          </button>
        </div>
        {items.length > 0 && (
          <ul className="space-y-1.5">
            {items.map((item, idx) => {
              const title = item.title || item.source || `Memory ${idx + 1}`;
              const snippet = (item.snippet || "").trim();
              return (
                <li key={item.id || `${title}-${idx}`} className="flex flex-wrap items-start justify-between gap-2 rounded-panel border border-line p-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">
                      <span className="mr-1.5 uppercase text-[10px] text-muted">{item.source || "memory"}</span>
                      {title}
                    </p>
                    {snippet ? <p className="mt-0.5 line-clamp-2 text-muted">{snippet}</p> : null}
                  </div>
                  <button
                    type="button"
                    className="min-h-9 shrink-0 rounded-panel border border-line px-2.5 font-medium"
                    onClick={() => {
                      const block = `[Shared context · ${title}]\n${snippet}`.trim();
                      onInsert(block);
                      setStatus(`Inserted "${title}" into your Build task.`);
                    }}
                  >
                    Insert into task
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </details>
  );
}
