import { useEffect, useId, useRef, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { HelpCircle, Link2, RefreshCw, ShieldCheck, Smartphone, X } from "lucide-react";
import {
  INITIAL_GATEWAY_PROBE,
  INITIAL_PHONE_PAIRING,
  normalizeGatewayProbe,
  normalizePairingProbe,
  shouldRenderSilentRouter,
  SILENT_ROUTER_CONTRACT_LABEL,
  SILENT_ROUTER_EVENTS,
  type GatewayProbeSummary,
  type PhonePairingSummary,
} from "@/lib/mind/silent-edge-router";
import { ComposerTriggerMenu } from "@/components/mind/composer-trigger-menu";
import { LiveMicAutoDetect } from "@/components/mind/live-mic-auto-detect";

/**
 * Silent, non-blocking edge module router anchored at the bottom-right corner.
 * Collapsed to a whisper pill by default so it never covers chat, composer, or the 3D brain.
 * Lazily probes Nyx routing and separate Phone Control App pairing manifest only when opened.
 */
export function SilentEdgeRouter() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [open, setOpen] = useState(false);
  const [gateway, setGateway] = useState<GatewayProbeSummary>(INITIAL_GATEWAY_PROBE);
  const [pairing, setPairing] = useState<PhonePairingSummary>(INITIAL_PHONE_PAIRING);
  const [probing, setProbing] = useState(false);
  const [checkingPairing, setCheckingPairing] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateNotice, setUpdateNotice] = useState<string | null>(null);
  const [deviceStatus, setDeviceStatus] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [stopNotice, setStopNotice] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const visible = shouldRenderSilentRouter(pathname);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !visible) return;
    const controller = new AbortController();
    setProbing(true);
    fetch("/api/mind/gateway-router", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          setGateway({ status: "unavailable", activeRouteLabel: "Unavailable (HTTP " + res.status + ")", freeProviders: [] });
          return;
        }
        const json = (await res.json().catch(() => null)) as unknown;
        setGateway(normalizeGatewayProbe(json));
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setGateway({ status: "unavailable", activeRouteLabel: "Unavailable", freeProviders: [] });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setProbing(false);
      });
    return () => controller.abort();
  }, [open, visible]);

  if (!visible) return null;

  const checkPairing = async () => {
    setCheckingPairing(true);
    try {
      const [manifestRes, statusRes] = await Promise.all([
        fetch("/api/mind/pairing/manifest", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        }),
        fetch("/api/mind/pairing/status", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        }).catch(() => null),
      ]);
      if (!manifestRes.ok) {
        setPairing({ ...INITIAL_PHONE_PAIRING, state: "unavailable", label: "Pairing manifest unavailable (HTTP " + manifestRes.status + ")" });
      } else {
        const json = (await manifestRes.json().catch(() => null)) as unknown;
        setPairing(normalizePairingProbe(json));
      }
      if (!statusRes) {
        setDeviceStatus("Live device status unreachable.");
      } else if (statusRes.status === 401) {
        setDeviceStatus("Sign in to view paired phone status.");
      } else if (!statusRes.ok) {
        setDeviceStatus(`Device status unavailable (HTTP ${statusRes.status}).`);
      } else {
        const body = (await statusRes.json().catch(() => null)) as { card?: { state?: string; deviceName?: string } } | null;
        const st = typeof body?.card?.state === "string" ? body.card.state : "unpaired";
        const dev = typeof body?.card?.deviceName === "string" ? body.card.deviceName : "";
        setDeviceStatus(dev ? `${dev}: ${st}` : `Device state: ${st}`);
      }
    } catch {
      setPairing({ ...INITIAL_PHONE_PAIRING, state: "unavailable", label: "Pairing manifest unavailable" });
    } finally {
      setCheckingPairing(false);
    }
  };

  const checkUpdates = async () => {
    setCheckingUpdates(true);
    try {
      const res = await fetch("/api/mind/desktop-update?check=cloud", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) {
        setUpdateNotice(`Update check unavailable (HTTP ${res.status}).`);
        return;
      }
      const data = (await res.json().catch(() => null)) as {
        build?: number;
        decision?: { action?: string };
        note?: string;
        contracts?: { mindOs?: string; nyxGateway?: string; phoneControlApp?: string };
      } | null;
      const ver = data?.contracts
        ? `v${data.contracts.mindOs ?? "?"} · Nyx ${data.contracts.nyxGateway ?? "?"} · Phone ${data.contracts.phoneControlApp ?? "?"}`
        : "";
      const summary = data?.note || (data?.decision?.action === "stay" ? "Up to date." : "Update check complete.");
      setUpdateNotice(ver ? `${summary} (${ver})` : summary);
    } catch {
      setUpdateNotice("Update check offline. Current copy stays active.");
    } finally {
      setCheckingUpdates(false);
    }
  };

  const openGuide = () => {
    setOpen(false);
    window.dispatchEvent(new CustomEvent(SILENT_ROUTER_EVENTS.OPEN_GUIDE, { detail: { mode: "tour" } }));
  };

  const dotClass =
    gateway.status === "ready"
      ? "mind-silent-router__dot mind-silent-router__dot--ready"
      : gateway.status === "degraded"
        ? "mind-silent-router__dot mind-silent-router__dot--degraded"
        : "mind-silent-router__dot";

  const sendEmergencyStop = async () => {
    setStopping(true);
    setStopNotice(null);
    try {
      const res = await fetch("/api/mind/pairing/stop", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "operator_silent_router_stop" }),
      });
      if (!res.ok) {
        if (res.status === 401) {
          setStopNotice("Sign in required to send remote stop.");
          return;
        }
        const errBody = (await res.json().catch(() => null)) as { error?: unknown } | null;
        const serverMsg = typeof errBody?.error === "string" ? errBody.error : "";
        if (res.status === 400 && /device not found/i.test(serverMsg)) {
          setStopNotice("No paired phone device is currently active. Local phone stop always works.");
          return;
        }
        setStopNotice(`Stop failed (HTTP ${res.status}). Local phone stop always works.`);
        return;
      }
      setStopNotice("Emergency stop dispatched.");
    } catch {
      setStopNotice("Network unavailable. Use the local stop on your phone.");
    } finally {
      setStopping(false);
    }
  };

  return (
    <div ref={rootRef} className="mind-silent-router" data-testid="silent-edge-router">
      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-label="Nyx router and Phone Control App"
          className="mind-silent-router__panel"
        >
          <div className="mind-silent-router__header">
            <span className="mind-silent-router__title">Nyx · Module Router</span>
            <button
              type="button"
              className="mind-silent-router__close"
              aria-label="Close router panel"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>

          <div className="mind-silent-router__section">
            <p className="mind-silent-router__label">Active Free Route</p>
            <p className="mind-silent-router__value" data-testid="silent-router-status">
              {probing ? "Checking…" : gateway.activeRouteLabel}
            </p>
            {gateway.freeProviders.length > 1 ? (
              <p className="mind-silent-router__hint">Available: {gateway.freeProviders.join(", ")}</p>
            ) : (
              <p className="mind-silent-router__hint">Free-first policy · zero paid fallback.</p>
            )}
            <p className="mind-silent-router__hint" data-testid="silent-router-contract">
              {SILENT_ROUTER_CONTRACT_LABEL}
            </p>
            {updateNotice ? (
              <p className="mind-silent-router__hint" role="status" data-testid="silent-router-update-notice">
                {updateNotice}
              </p>
            ) : null}
          </div>

          <div className="mind-silent-router__section">
            <p className="mind-silent-router__label">
              <Smartphone size={12} aria-hidden="true" className="inline-block mr-1 align-[-1px]" />
              Phone Control App
            </p>
            <p className="mind-silent-router__value">{pairing.label}</p>
            {deviceStatus ? (
              <p className="mind-silent-router__hint" data-testid="silent-router-device-status">
                {deviceStatus}
              </p>
            ) : null}
            <p className="mind-silent-router__hint">{pairing.platformHint}</p>
            <p className="mind-silent-router__hint">
              <ShieldCheck size={12} aria-hidden="true" className="inline-block mr-1 align-[-1px]" />
              3 safety tiers + local emergency stop. Mind OS never taps your phone directly.
            </p>
            {stopNotice ? (
              <p className="mind-silent-router__hint" role="status" data-testid="silent-router-stop-notice">
                {stopNotice}
              </p>
            ) : null}
            <div className="mind-silent-router__actions">
              <button
                type="button"
                className="mind-silent-router__action"
                disabled={checkingPairing}
                onClick={() => void checkPairing()}
              >
                <RefreshCw size={12} aria-hidden="true" />
                {checkingPairing ? "Checking…" : "Check pairing manifest"}
              </button>
              <button
                type="button"
                className="mind-silent-router__action"
                data-testid="silent-router-check-updates"
                disabled={checkingUpdates}
                onClick={() => void checkUpdates()}
              >
                {checkingUpdates ? "Checking updates…" : "Check updates"}
              </button>
              <button
                type="button"
                className="mind-silent-router__action"
                data-testid="silent-router-emergency-stop"
                disabled={stopping}
                onClick={() => void sendEmergencyStop()}
              >
                {stopping ? "Stopping…" : "Emergency stop"}
              </button>
              <a
                href="/?section=connected"
                className="mind-silent-router__action"
                onClick={() => setOpen(false)}
              >
                <Link2 size={12} aria-hidden="true" />
                Connections
              </a>
            </div>
          </div>

          <div className="mind-silent-router__footer">
            <button
              type="button"
              className="mind-silent-router__help"
              data-testid="silent-router-how-it-works"
              onClick={openGuide}
            >
              <HelpCircle size={13} aria-hidden="true" />
              How does this part work?
            </button>
          </div>
        </div>
      ) : null}

      <button
        ref={triggerRef}
        type="button"
        className="mind-silent-router__pill"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label="Open quiet Nyx router and Phone Control App panel"
        data-testid="silent-edge-router-trigger"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={dotClass} aria-hidden="true" />
        <span>Nyx · Phone</span>
      </button>
      <ComposerTriggerMenu />
      <LiveMicAutoDetect />
    </div>
  );
}
