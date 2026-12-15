import { useEffect, useRef, useState } from "react";
import {
  AndroidWebViewProviderVaultBridge,
  DesktopApiProviderVaultBridge,
  WKWebViewProviderVaultBridge,
  initializeOrUnlockProviderBrainVault,
  type ProviderBrainNativeVaultStore,
} from "@/lib/mind/provider-brain-native-vault";
import { getBearerToken } from "@/lib/auth/client";

type NativeWindow = Window & {
  webkit?: { messageHandlers?: { providerVault?: { postMessage(message: unknown): Promise<unknown> } } };
  MindOSProviderVault?: ConstructorParameters<typeof AndroidWebViewProviderVaultBridge>[0];
};

export function ProviderBrainNativeVaultSettings({ ownerId }: { ownerId: string }) {
  const store = useRef<ProviderBrainNativeVaultStore | null>(null);
  const [availability, setAvailability] = useState<"checking" | "available" | "unavailable">("checking");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Checking for a native device vault…");

  useEffect(() => {
    const host = window as NativeWindow;
    const ios = host.webkit?.messageHandlers?.providerVault;
    if (ios) {
      store.current = new WKWebViewProviderVaultBridge(ios);
      setAvailability("available");
      setStatus("iOS Keychain vault bridge detected. It is not initialized for this account yet.");
      return;
    }
    if (host.MindOSProviderVault) {
      store.current = new AndroidWebViewProviderVaultBridge(host.MindOSProviderVault);
      setAvailability("available");
      setStatus("Android Keystore vault bridge detected. It is not initialized for this account yet.");
      return;
    }
    setAvailability("unavailable");
    setStatus("This browser has no native Keychain/Keystore bridge. No localStorage fallback will be used.");
    void (async () => {
      try {
        const token = getBearerToken();
        const response = await fetch("/api/mind/provider-brain-vault", {
          credentials: "same-origin",
          cache: "no-store",
          headers: token ? { authorization: `Bearer ${token}` } : {},
        });
        const result = await response.json() as { ok?: unknown; available?: unknown };
        if (response.ok && result.ok === true && result.available === true) {
          store.current = new DesktopApiProviderVaultBridge(ownerId, token ?? undefined);
          setAvailability("available");
          setStatus("Native desktop OS credential-store host detected. The local vault is not initialized for this account yet.");
        } else {
          setAvailability("unavailable");
          setStatus("No native device or desktop secure-storage host is available. No browser-storage fallback will be used.");
        }
      } catch {
        setAvailability("unavailable");
        setStatus("Native secure storage is unavailable in this browser session. No browser-storage fallback will be used.");
      }
    })();
  }, [ownerId]);

  async function initialize() {
    if (!store.current || busy) return;
    setBusy(true);
    setStatus("Authenticate on this device to initialize or unlock the protected vault…");
    try {
      const result = await initializeOrUnlockProviderBrainVault(store.current, ownerId);
      setStatus(result.created
        ? "Native provider vault initialized. The device key is stored by the operating system; future reads and writes require device authentication."
        : "Native provider vault unlocked and verified for this account. The existing vault was preserved.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Native provider vault could not be initialized.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 rounded-panel border border-line bg-bg p-3" data-testid="provider-brain-native-vault">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="font-semibold">Provider Brain · Device secure vault</h4>
          <p className="mt-1 text-xs text-muted">Stores the local Provider Brain vault behind the device’s native secure store. This does not add, upload, or test provider API credentials.</p>
        </div>
        <button type="button" className="min-h-10 rounded-panel border border-line px-3 font-semibold disabled:opacity-50" disabled={availability !== "available" || busy} onClick={() => void initialize()}>
          {busy ? "Authenticating…" : "Initialize / unlock"}
        </button>
      </div>
      <p className="mt-2 text-xs text-muted" role="status" aria-live="polite">{status}</p>
    </div>
  );
}
