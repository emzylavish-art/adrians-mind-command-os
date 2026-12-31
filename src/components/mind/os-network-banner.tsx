import { Wifi, WifiOff } from "lucide-react";
import { useEffect, useState } from "react";

/**
 * Lightweight, honest network-connectivity banner using browser online/offline events.
 * Never polls external hosts or invents server health metrics.
 */
export function OsNetworkBanner() {
  const [offline, setOffline] = useState(false);
  const [recovered, setRecovered] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setOffline(!window.navigator.onLine);
    let timer: ReturnType<typeof setTimeout> | null = null;

    const onOffline = () => {
      if (timer) clearTimeout(timer);
      setRecovered(false);
      setOffline(true);
    };
    const onOnline = () => {
      setOffline(false);
      setRecovered(true);
      timer = setTimeout(() => setRecovered(false), 3200);
    };

    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  if (!offline && !recovered) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="os-network-banner"
      className={`fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-[120] -translate-x-1/2 inline-flex max-w-[calc(100vw-2rem)] items-center gap-2 rounded-full border px-4 py-2 text-xs font-medium shadow-lg backdrop-blur-md ${
        offline
          ? "border-amber-400/50 bg-amber-950/90 text-amber-100"
          : "border-emerald-400/50 bg-emerald-950/90 text-emerald-100"
      }`}
    >
      {offline ? <WifiOff size={13} aria-hidden="true" /> : <Wifi size={13} aria-hidden="true" />}
      <span>
        {offline
          ? "You are offline. Local workspace notes remain viewable; remote actions pause until reconnected."
          : "Connection restored."}
      </span>
    </div>
  );
}
