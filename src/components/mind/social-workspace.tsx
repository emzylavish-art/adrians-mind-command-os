import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { previewPathPrefix } from "@/lib/preview-path-prefix";
import { applySocialConnectionOwner } from "../../../scripts/sign-out-plan.mjs";
import "@/styles/mind-os-phase4.css";

const SOCIAL_EMBED_OVERRIDES = `
:host{position:relative;display:block;min-height:70dvh;overflow:auto;transform:translateZ(0);-webkit-text-fill-color:currentColor;font-weight:450;background:transparent}
:host .sidebar{position:sticky;top:0;inset:auto;width:100%;height:auto;padding:10px 14px;border-right:0;border-bottom:1px solid rgba(255,255,255,0.08);background:rgba(8,10,18,0.82);backdrop-filter:blur(18px) saturate(140%);-webkit-backdrop-filter:blur(18px) saturate(140%);display:flex;flex-direction:row;align-items:center;gap:8px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;z-index:6}
:host .sidebar::-webkit-scrollbar{display:none}
:host .sidebar .brand,:host #theme-toggle{display:none!important}
:host .sidebar nav{display:flex;flex-direction:row;flex-wrap:nowrap;align-items:center;gap:4px;margin:0;flex:0 0 auto}
:host .sidebar nav a,:host .rail-bottom>a{display:inline-flex;align-items:center;gap:6px;min-height:40px;padding:0 13px;border-radius:999px;border:1px solid transparent;white-space:nowrap;font-size:12.5px;font-weight:550;color:#94a3b8;text-decoration:none}
:host .sidebar nav a[aria-current="page"],:host .rail-bottom>a[aria-current="page"]{color:#f8fafc;border-color:rgba(139,92,246,0.48);background:linear-gradient(135deg,rgba(99,102,241,0.24),rgba(124,58,237,0.3))}
:host .rail-bottom{margin:0 0 0 auto;display:flex;flex-direction:row;align-items:center;gap:8px;position:static;flex-shrink:0}
:host .rail-bottom p{margin:0;padding:4px 10px;border-radius:999px;border:1px solid rgba(245,158,11,0.36);background:rgba(245,158,11,0.12);color:#fcd34d;font-size:11px;font-weight:600;white-space:nowrap}
:host #workspace{margin-left:0!important;padding:20px clamp(14px,3vw,28px) calc(40px + env(safe-area-inset-bottom,0px));max-width:79rem;margin-inline:auto!important}
:host .top{align-items:center;margin-bottom:14px;gap:12px;flex-wrap:wrap}
:host h1{font-size:clamp(22px,3vw,30px);letter-spacing:-0.03em}
:host #refresh{min-height:40px;padding:0 14px;border-radius:999px;border:1px solid rgba(255,255,255,0.13);background:rgba(15,20,36,0.68);color:#f8fafc;font-size:12px;font-weight:600}
:host .status-line{border-color:rgba(245,158,11,0.32);background:rgba(245,158,11,0.08);color:#fcd34d;border-radius:999px;padding:6px 12px;font-size:12px;min-height:0}
:host .metrics>a{background:rgba(15,20,36,0.58);border:1px solid rgba(255,255,255,0.08);border-radius:14px;backdrop-filter:blur(14px)}
:host .list,:host .review-list,:host .campaign-card,:host .editor,:host .digest,:host .platform{background:rgba(15,20,36,0.58);border:1px solid rgba(255,255,255,0.08);border-radius:14px}
@media(max-width:800px){
  :host .sidebar{position:sticky;padding:8px 10px}
  :host .sidebar nav a,:host .rail-bottom>a,:host #refresh{min-height:44px;padding:0 12px}
  :host .rail-bottom{margin-left:0}
  :host #workspace{padding:16px 12px calc(44px + env(safe-area-inset-bottom,0px))}
}
@media(prefers-reduced-motion:reduce){
  :host *{animation:none!important;transition:none!important}
}
`;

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
      style.textContent = (await cssResult.text()).replaceAll(":root", ":host").replaceAll("body{", ":host{").replace(/\bmain(?=\s*\{)/g, "#workspace")
        + "\n"
        + SOCIAL_EMBED_OVERRIDES;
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
  return <section data-testid="adrian-social-workspace" aria-label="Adrian Social workspace" className="mind-p4-stage">
    <div className="mx-auto flex max-w-[79rem] flex-wrap items-center justify-between gap-2 px-3 pt-2 pb-1 md:px-5">
      {returnHref ? <a className={exitClass} href={returnHref}>{exitLabel}</a>
        : <button type="button" className={exitClass} onClick={onReturn}>{exitLabel}</button>}
      <p className="mind-p4-pill mind-p4-pill-amber text-xs" role="status">
        A phone cannot reach 127.0.0.1:8765. Live platform connections are unverified.
      </p>
    </div>
    {status === "loading" && <p role="status" className="px-5 py-3 text-sm text-muted">Loading Adrian Social…</p>}
    {status === "failed" && <div className="px-5 py-3" role="alert">
      <p className="text-sm text-fg">Adrian Social could not load.</p>
      <button type="button" className="mt-2 min-h-11 underline text-sm" onClick={() => retry(value => value + 1)}>Retry</button>
    </div>}
    <div ref={content} />
  </section>;
}
