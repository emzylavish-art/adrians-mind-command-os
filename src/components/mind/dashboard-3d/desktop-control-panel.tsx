import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Laptop,
  Link2,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { getBearerToken } from "@/lib/auth/client";

type PairedAgent = {
  id: string;
  label: string;
  registeredAt: string;
  lastSeenAt: string | null;
  readiness: { online: boolean; reason?: string };
  capabilities: Record<string, unknown> | null;
};

type PendingApproval = {
  id: string;
  token: string;
  command: string;
  agentId: string | null;
  agentLabel: string | null;
  createdAt: string;
  expiresAt: string;
  status: string;
};

type PcStatusPayload = {
  ok: boolean;
  error?: string;
  detail?: string;
  agents?: PairedAgent[];
  onlineAgentIds?: string[];
  stopState?: { halted?: boolean; reason?: string } | null;
  hostedBuild?: { id: string; label: string; online: boolean; ready: boolean } | null;
};

function authHeaders(json = false): Record<string, string> {
  const token = getBearerToken();
  return {
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(json ? { "content-type": "application/json" } : {}),
  };
}

/**
 * Interactive Desktop Control & Intervention Hub embedded inside Command Nexus Dashboard.
 * Uses only real /api/mind/pc/* endpoints (zero simulated execution or fabricated metrics).
 */
export function DashboardDesktopControlPanel({
  ownerId,
  onOpenSafety,
}: {
  ownerId: string;
  onOpenSafety: () => void;
}) {
  const [status, setStatus] = useState<PcStatusPayload | null>(null);
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [commandText, setCommandText] = useState("");
  const [sending, setSending] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);
  const [pairLabel, setPairLabel] = useState("Adrien Desktop");
  const [pairSecret, setPairSecret] = useState("");
  const [issuedToken, setIssuedToken] = useState<{ agentId: string; token: string } | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [statusRes, approvalsRes] = await Promise.all([
        fetch("/api/mind/pc/status", { credentials: "same-origin", cache: "no-store", headers: authHeaders() }),
        fetch("/api/mind/pc/approvals", { credentials: "same-origin", cache: "no-store", headers: authHeaders() }),
      ]);
      const statusJson = (await statusRes.json().catch(() => ({ ok: false }))) as PcStatusPayload;
      setStatus(statusJson);
      if (approvalsRes.ok) {
        const appJson = (await approvalsRes.json().catch(() => ({}))) as { approvals?: PendingApproval[] };
        setApprovals(Array.isArray(appJson.approvals) ? appJson.approvals : []);
      } else {
        setApprovals([]);
      }
    } catch {
      setStatus({ ok: false, error: "Could not reach desktop control endpoints." });
    } finally {
      setLoading(false);
    }
  }, [ownerId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const sendCommand = async () => {
    const trimmed = commandText.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setNotice("");
    try {
      const res = await fetch("/api/mind/pc/status", {
        method: "POST",
        credentials: "same-origin",
        headers: authHeaders(true),
        body: JSON.stringify({ text: trimmed }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        ran?: boolean;
        output?: string;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setNotice(json.error || `Desktop command was not executed (HTTP ${res.status}).`);
      } else {
        setNotice(json.output || (json.ran ? "Desktop command completed." : "No desktop action ran."));
        setCommandText("");
        void loadAll();
      }
    } catch {
      setNotice("Desktop command request failed. Check your connection.");
    } finally {
      setSending(false);
    }
  };

  const handleApproval = async (item: PendingApproval, decision: "approve" | "deny") => {
    if (actionBusyId) return;
    setActionBusyId(item.id);
    setNotice("");
    try {
      const res = await fetch(`/api/mind/pc/${decision}`, {
        method: "POST",
        credentials: "same-origin",
        headers: authHeaders(true),
        body: JSON.stringify({
          approvalId: item.id,
          token: item.token,
          command: item.command,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; text?: string };
      setNotice(
        json.ok
          ? json.text || (decision === "approve" ? "Approved and dispatched to desktop." : "Denied — nothing ran.")
          : json.error || `Could not ${decision} action.`,
      );
      void loadAll();
    } catch {
      setNotice(`Failed to ${decision} pending desktop action.`);
    } finally {
      setActionBusyId(null);
    }
  };

  const pairDesktop = async () => {
    if (sending) return;
    setSending(true);
    setNotice("");
    try {
      const res = await fetch("/api/mind/pc/register", {
        method: "POST",
        credentials: "same-origin",
        headers: authHeaders(true),
        body: JSON.stringify({
          label: pairLabel.trim() || "Adrien Desktop",
          pairingSecret: pairSecret.trim() || undefined,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        agentId?: string;
        agentToken?: string;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.agentId || !json.agentToken) {
        setNotice(json.error || "Desktop pairing was rejected. Check pairing secret configuration.");
      } else {
        setIssuedToken({ agentId: json.agentId, token: json.agentToken });
        setPairSecret("");
        setNotice("Desktop paired. Store the one-time token on your PC agent now, then clear it here.");
        void loadAll();
      }
    } catch {
      setNotice("Could not register desktop agent.");
    } finally {
      setSending(false);
    }
  };

  const unpairAgent = async (agentId: string) => {
    if (actionBusyId) return;
    setActionBusyId(agentId);
    setNotice("");
    try {
      const res = await fetch(`/api/mind/pc/register?agentId=${encodeURIComponent(agentId)}`, {
        method: "DELETE",
        credentials: "same-origin",
        headers: authHeaders(),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      setNotice(json.ok ? "Desktop agent removed." : json.error || "Could not remove desktop agent.");
      void loadAll();
    } catch {
      setNotice("Failed to remove desktop agent.");
    } finally {
      setActionBusyId(null);
    }
  };

  const agents = status?.agents ?? [];
  const onlineIds = new Set(status?.onlineAgentIds ?? []);
  const halted = Boolean(status?.stopState?.halted);

  return (
    <section
      className="nexus-panel nexus-desktop-hub"
      aria-label="Desktop control and intervention"
      data-testid="dashboard-desktop-control"
    >
      <div className="nexus-panel-head">
        <h2><Laptop size={17} /> Desktop Control</h2>
        <span
          className="nexus-tag"
          data-state={halted ? "attention" : onlineIds.size > 0 ? "active" : "unknown"}
        >
          {halted ? "STOPPED" : onlineIds.size > 0 ? `${onlineIds.size} ONLINE` : "OFFLINE"}
        </span>
      </div>

      <p className="nexus-muted">
        Intervene directly on your paired desktop, approve or deny queued actions, and steer Mind OS without leaving the Dashboard.
      </p>

      <div className="nexus-desktop-hub__actions">
        <button type="button" onClick={() => void loadAll()} disabled={loading}>
          <RefreshCw size={13} /> {loading ? "Checking…" : "Refresh"}
        </button>
        <button type="button" onClick={() => setPairOpen((v) => !v)}>
          <Link2 size={13} /> {pairOpen ? "Hide pair" : "Pair desktop"}
        </button>
        <button type="button" className="nexus-stop" onClick={onOpenSafety}>
          <ShieldAlert size={13} /> Stop
        </button>
      </div>

      <div className="nexus-desktop-hub__agents" role="list" aria-label="Paired desktops">
        {agents.length > 0 ? (
          agents.map((agent) => {
            const isOnline = onlineIds.has(agent.id) || agent.readiness?.online;
            return (
              <div key={agent.id} className="nexus-desktop-hub__agent" role="listitem">
                <div>
                  <strong>
                    <i
                      className="nexus-indicator"
                      style={{ background: isOnline ? "#10b981" : "#94a3b8" }}
                    />
                    {agent.label}
                  </strong>
                  <small>
                    {isOnline ? "Online" : "Offline"} · Last seen{" "}
                    {agent.lastSeenAt ? new Date(agent.lastSeenAt).toLocaleString() : "never"}
                  </small>
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${agent.label}`}
                  disabled={actionBusyId === agent.id}
                  onClick={() => void unpairAgent(agent.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            );
          })
        ) : (
          <p className="nexus-micro">
            {status?.error || status?.detail || "No paired desktop online yet."}
          </p>
        )}
      </div>

      {pairOpen ? (
        <div className="nexus-desktop-hub__pair">
          <label>
            <span>Device name</span>
            <input
              type="text"
              value={pairLabel}
              onChange={(e) => setPairLabel(e.target.value)}
              placeholder="Adrien Desktop"
              maxLength={60}
            />
          </label>
          <label>
            <span>Pairing secret (if set on server)</span>
            <input
              type="password"
              value={pairSecret}
              onChange={(e) => setPairSecret(e.target.value)}
              placeholder="Optional MIND_PC_PAIRING_SECRET"
              autoComplete="off"
            />
          </label>
          <button type="button" onClick={() => void pairDesktop()} disabled={sending}>
            Generate pairing token
          </button>
          {issuedToken ? (
            <div className="nexus-desktop-hub__token" role="alert">
              <small>Shown once for {issuedToken.agentId} — store on PC agent only:</small>
              <code>{issuedToken.token}</code>
              <button type="button" onClick={() => setIssuedToken(null)}>
                Clear token from screen
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <form
        className="nexus-desktop-hub__cmd"
        onSubmit={(e) => {
          e.preventDefault();
          void sendCommand();
        }}
      >
        <input
          type="text"
          aria-label="Send desktop command or intervention"
          placeholder="Ask or intervene on your desktop…"
          value={commandText}
          onChange={(e) => setCommandText(e.target.value)}
          maxLength={600}
        />
        <button type="submit" disabled={sending || !commandText.trim() || halted}>
          <Send size={13} /> {sending ? "Sending…" : "Send"}
        </button>
      </form>

      {approvals.length > 0 ? (
        <div className="nexus-desktop-hub__approvals" aria-label="Pending desktop approvals">
          <p className="nexus-small">{approvals.length} pending intervention(s)</p>
          {approvals.map((item) => (
            <div key={item.id} className="nexus-desktop-hub__approval">
              <div>
                <strong>{item.agentLabel || "Paired PC"}</strong>
                <code>{item.command}</code>
              </div>
              <div className="nexus-desktop-hub__approval-btns">
                <button
                  type="button"
                  disabled={actionBusyId === item.id || halted}
                  onClick={() => void handleApproval(item, "approve")}
                >
                  <Check size={13} /> Approve
                </button>
                <button
                  type="button"
                  className="nexus-stop"
                  disabled={actionBusyId === item.id}
                  onClick={() => void handleApproval(item, "deny")}
                >
                  <X size={13} /> Deny
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {notice ? <p className="nexus-micro" role="status">{notice}</p> : null}

      <div className="nexus-desktop-hub__links">
        <a href="/?section=build">Build</a>
        <a href="/?section=connected">Connections</a>
        <a href="/?section=speak">Speak</a>
        <a href="/?section=intelligence">Intelligence</a>
      </div>
    </section>
  );
}
