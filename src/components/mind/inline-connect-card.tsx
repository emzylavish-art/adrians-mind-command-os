import { memo, useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, Plug } from "lucide-react";
import { getBearerToken } from "@/lib/auth/client";
import type { InlineConnectCardSpec } from "@/lib/mind/inline-connect-cards";

type LiveCardStatus = "checking" | "connected" | "disconnected" | "signin" | "panel";

const STATUS_CACHE_TTL_MS = 30_000;
const statusCache = new Map<string, { status: LiveCardStatus; detail?: string; at: number }>();

async function fetchLiveCardStatus(spec: InlineConnectCardSpec): Promise<{ status: LiveCardStatus; detail?: string }> {
  const cached = statusCache.get(spec.id);
  if (cached && Date.now() - cached.at < STATUS_CACHE_TTL_MS) {
    return { status: cached.status, detail: cached.detail };
  }

  if (spec.kind === "panel" && !spec.statusEndpoint) {
    return { status: "panel" };
  }

  const token = getBearerToken();
  if (!token) {
    return { status: spec.kind === "oauth" ? "signin" : "panel" };
  }

  const url =
    spec.kind === "oauth" && spec.oauthSlug
      ? `/api/mind/oauth/${encodeURIComponent(spec.oauthSlug)}/status`
      : spec.statusEndpoint;
  if (!url) return { status: "panel" };

  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${token}`,
      },
    });
    if (res.status === 401 || res.status === 403) {
      const result = { status: "signin" as const };
      statusCache.set(spec.id, { ...result, at: Date.now() });
      return result;
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    let connected = false;
    if (spec.kind === "oauth") {
      connected = body.state === "connected" || body.connected === true;
    } else if (spec.id === "colab") {
      connected = Boolean(body.activeTunnelUrl || body.connected);
    } else if (spec.id === "harnesses") {
      const list = Array.isArray(body.harnesses) ? body.harnesses : [];
      connected = list.some((h) => h && typeof h === "object" && (h as { available?: boolean }).available === true);
    } else if (spec.id === "phone_control") {
      connected = Boolean(body.paired || body.activeSession);
    }
    const detail = typeof body.detail === "string" ? body.detail : undefined;
    const result: { status: LiveCardStatus; detail?: string } = {
      status: connected ? "connected" : "disconnected",
      ...(detail ? { detail } : {}),
    };
    statusCache.set(spec.id, { ...result, at: Date.now() });
    return result;
  } catch {
    return { status: spec.kind === "oauth" ? "disconnected" : "panel" };
  }
}

export const InlineConnectCard = memo(function InlineConnectCard({
  spec,
  reason,
}: {
  spec: InlineConnectCardSpec;
  reason?: string;
}) {
  const [liveStatus, setLiveStatus] = useState<LiveCardStatus>(
    spec.kind === "oauth" ? "checking" : spec.statusEndpoint ? "checking" : "panel",
  );
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    let active = true;
    void fetchLiveCardStatus(spec).then((res) => {
      if (active) setLiveStatus(res.status);
    });
    return () => {
      active = false;
    };
  }, [spec]);

  function handleAction() {
    if (liveStatus === "signin") {
      window.location.assign("/login");
      return;
    }
    if (spec.kind === "oauth" && spec.oauthSlug) {
      setConnecting(true);
      const returnTo = `${window.location.pathname}${window.location.search}`;
      const startUrl = `/api/mind/oauth/${encodeURIComponent(spec.oauthSlug)}/start?returnTo=${encodeURIComponent(returnTo)}`;
      window.location.assign(startUrl);
      return;
    }
    window.location.assign(spec.settingsHref);
  }

  return (
    <div
      className="mind-inline-connect-card"
      data-testid={`inline-connect-card-${spec.id}`}
      data-connect-status={liveStatus}
      role="region"
      aria-label={`${spec.title} connection`}
    >
      <div className={`mind-inline-connect-icon mind-inline-connect-icon--${spec.accent}`} aria-hidden="true">
        <span>{spec.badge}</span>
      </div>
      <div className="mind-inline-connect-body">
        <div className="mind-inline-connect-title">{spec.title}</div>
        <div className="mind-inline-connect-desc">{reason || spec.description}</div>
      </div>
      <div className="mind-inline-connect-action">
        {liveStatus === "connected" ? (
          <span className="mind-inline-connect-pill mind-inline-connect-pill--connected" data-testid={`inline-connect-status-${spec.id}`}>
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>Connected</span>
          </span>
        ) : (
          <button
            type="button"
            className="mind-inline-connect-btn"
            disabled={connecting}
            onClick={handleAction}
            data-testid={`inline-connect-btn-${spec.id}`}
          >
            {liveStatus === "panel" ? (
              <ExternalLink size={14} aria-hidden="true" />
            ) : (
              <Plug size={14} aria-hidden="true" />
            )}
            <span>
              {connecting
                ? "Opening..."
                : liveStatus === "signin"
                  ? "Sign in"
                  : liveStatus === "panel"
                    ? "Open setup"
                    : "Connect"}
            </span>
          </button>
        )}
      </div>
    </div>
  );
});
