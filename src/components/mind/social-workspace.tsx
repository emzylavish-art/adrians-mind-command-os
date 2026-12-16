import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { previewPathPrefix } from "@/lib/preview-path-prefix";
import { applySocialConnectionOwner } from "../../../scripts/sign-out-plan.mjs";

export default function SocialWorkspace({ onReturn, returnHref, ownerId = null }: { onReturn: () => void; returnHref?: string; ownerId?: string | null }) {
  const content = useRef<HTMLDivElement>(null);
  const [attempt, retry] = useState(0);
  const [status, setStatus] = useState<"loading" | "loaded" | "failed">("loading");
  useEffect(() => {
    const outlet = content.current;
    if (!outlet) return;
    if (ownerId) {
      try { applySocialConnectionOwner(sessionStorage, localStorage, ownerId); } catch { /* private mode */ }
    }
    const lifetime = new AbortController();
    const directory = (previewPathPrefix(location.hostname, location.pathname) ?? "") + "/apps/social/";
    let mountedPanel: HTMLElement | null = null;
    setStatus("loading");
    void (async () => {
      const result = await fetch(directory + "index.html", { signal: lifetime.signal, mode: "same-origin" });
      if (!result.ok) throw new Error();
      const template = new DOMParser().parseFromString(await result.text(), "text/html");
      const panel = template.querySelector<HTMLElement>("[data-adrian-social]");
      if (!panel) throw new Error();
      panel.removeAttribute("data-standalone");
      const workspace = panel.querySelector<HTMLElement>("main#workspace");
      if (workspace) {
        const embeddedWorkspace = document.createElement("div");
        for (const attribute of workspace.attributes) embeddedWorkspace.setAttribute(attribute.name, attribute.value);
        embeddedWorkspace.append(...workspace.childNodes);
        workspace.replaceWith(embeddedWorkspace);
      }
      for (const asset of panel.querySelectorAll("img[src], a[href]")) {
        const attribute = asset instanceof HTMLImageElement ? "src" : "href";
        const value = asset.getAttribute(attribute);
        if (value?.startsWith("assets/") || value?.startsWith("installer/")) asset.setAttribute(attribute, directory + value);
      }
      const cssResult = await fetch(directory + "styles.css", { signal: lifetime.signal, mode: "same-origin" });
      if (!cssResult.ok) throw new Error();
      if (lifetime.signal.aborted) return;
      mountedPanel = panel;
      const shadow = panel.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      // The host sits inside .shell, whose light-theme text rules (color,
      // -webkit-text-fill-color, font-weight) cascade into the host and win
      // over :host declarations — the shadow root then paints black text on
      // the app's dark surfaces. Reset the three inherited paint channels on
      // the host so the app styles itself (currentcolor keeps per-element
      // colors working inside the shadow root).
      style.textContent = ":host{position:relative;display:block;min-height:70dvh;overflow:auto;transform:translateZ(0);-webkit-text-fill-color:currentColor;font-weight:450}\n:host .sidebar{position:absolute}\n@media(max-width:800px){:host .sidebar{position:relative}}\n"
        + (await cssResult.text()).replaceAll(":root", ":host").replaceAll("body{", ":host{").replace(/\bmain(?=\s*\{)/g, "#workspace");
      shadow.append(style, ...panel.childNodes);
      const script = document.createElement("script");
      script.src = directory + "app.js";
      let ready = false;
      panel.addEventListener("adrian-social:ready", () => {
        ready = true;
        setStatus("loaded");
      }, { once: true, signal: lifetime.signal });
      script.addEventListener("load", () => {
        if (!ready) setStatus("failed");
      }, { once: true, signal: lifetime.signal });
      script.addEventListener("error", () => { setStatus("failed"); }, { once: true, signal: lifetime.signal });
      outlet.replaceChildren(panel);
      panel.dataset.socialOwner = ownerId ?? "";
      panel.append(script);
    })().catch(() => {
      if (!lifetime.signal.aborted) {
        outlet.replaceChildren();
        setStatus("failed");
      }
    });
    return () => {
      lifetime.abort();
      mountedPanel?.dispatchEvent(new Event("adrian-social:dispose"));
      outlet.replaceChildren();
    };
  }, [attempt, ownerId]);
  const exitClass = "inline-flex min-h-11 items-center gap-2 rounded-panel px-3 text-sm text-muted hover:text-fg";
  const exitLabel = <><ArrowLeft aria-hidden="true" size={16} /> Back to workspace</>;
  return <section data-testid="adrian-social-workspace" aria-label="Adrian Social workspace">
    <div className="mx-auto max-w-[79rem] px-3 pt-2 md:px-5">
      {returnHref ? <a className={exitClass} href={returnHref}>{exitLabel}</a>
        : <button type="button" className={exitClass} onClick={onReturn}>{exitLabel}</button>}
      <p className="max-w-3xl py-2 text-sm text-muted">A phone cannot reach 127.0.0.1:8765. Live platform connections are unverified.</p>
    </div>
    {status === "loading" && <p role="status" className="px-5 py-3">Loading Adrian Social…</p>}
    {status === "failed" && <div className="px-5 py-3" role="alert">
      <p>Adrian Social could not load.</p>
      <button type="button" className="min-h-11 underline" onClick={() => retry(value => value + 1)}>Retry</button>
    </div>}
    <div ref={content} />
  </section>;
}
