import { useEffect, useRef, useState } from "react";
import { getBearerToken } from "@/lib/auth/client";
import { saveCustomConnectionFn } from "@/lib/mind/custom-connection-fns";
import { operatorDestination, operatorCards, pastedProviderKey } from "@/lib/mind/eve-operator";

import { SETTINGS_PANES, type SettingsPane } from "@/lib/mind/app-location";

const providers = new Map([
  ["openai","https://api.openai.com/v1"], ["xai","https://api.x.ai/v1"],
  ["anthropic","https://api.anthropic.com/v1"], ["gemini","https://generativelanguage.googleapis.com/v1beta"],
  ["openrouter","https://openrouter.ai/api/v1"],
]);

type CredentialRequest = {
  owner: string;
  provider: string;
  endpoint?: string;
  connectorKind?: "http" | "mcp";
};

export function useEveControl(options: {
  owner: string | null | undefined; halted: boolean;
  open: (target: NonNullable<ReturnType<typeof operatorDestination>>) => void;
  search: (query: string, open: boolean) => string;
  pane: (target: SettingsPane) => void;
  mcp: (text: string) => Promise<string>;
  setting: (name: string, enabled: boolean) => void;
  notice: (message: string) => void;
}) {
  const [credential, setCredential] = useState<CredentialRequest | null>(null);
  const [selection, setSelection] = useState<{ owner: typeof options.owner; names: string[] } | null>(null);
  const live = useRef(options);
  live.current = options;
  async function execute(raw: string): Promise<string | null> {
    const text = raw.trim().replace(/[.!?]$/, "");
    if (/^(?:show|list) (?:workspace|operator) commands$/i.test(text)) {
      return "Open a workspace or named settings pane. Find workspace item NAME, or open workspace item EXACT NAME. Show cards for one or two workspaces. Turn dictation, live dictation, dictation history, read aloud, reduced motion, higher contrast or comfortable reading spacing on or off. Add a provider, HTTP connector or MCP connector by name and HTTPS endpoint. Ask to list MCP tools, then call an advertised operation.";
    }
    const open = /^(?:please )?(?:open|go to|take me to) (?:the )?(.+)$/i.exec(text);
    const target = open && operatorDestination(open[1]);
    const search = /^(find|open) workspace item (.{1,200})$/i.exec(text);
    const pane = open && SETTINGS_PANES.find(name => open[1].toLowerCase() === name + " settings");
    const suffix = /^(?:turn|switch) (dictation|read aloud|dictation history|live dictation|reduced motion|higher contrast|comfortable reading spacing) (on|off)$/i.exec(text);
    const prefix = /^(?:turn|switch) (on|off) (dictation|read aloud|dictation history|live dictation|reduced motion|higher contrast|comfortable reading spacing)$/i.exec(text);
    const toggle = suffix ?? (prefix && [text, prefix[2], prefix[1]]);
    const key = /^(?:add|save|connect|set up) (?:my )?(openai|xai|anthropic|gemini|openrouter)(?: api key| key)?$/i.exec(text);
    const custom = /^add provider (.{1,80}?) (https:\/\/\S+)$/i.exec(text);
    const connector = /^add (authenticated )?(mcp|http) connector (.{1,80}?) (https:\/\/\S+)$/i.exec(text);
    const cards = operatorCards(raw);
    if (/^(?:list|show) (?:my |available )?mcp tools[.!?]?$/i.test(text) || /^(?:call|use|run) mcp tool [a-z0-9_-]+/i.test(text)) {
      if (options.halted) return "Emergency stop is on.";
      return options.mcp(raw.trim());
    }
    if (!search && !target && !pane && !toggle && !key && !custom && !connector && !cards.length) return null;
    if (options.halted) return "Emergency stop is on.";
    if (search) return options.search(search[2], search[1].toLowerCase() === "open");
    if (pane) { options.pane(pane); return "Opened " + pane + " settings."; }
    if (cards.length) { setSelection({ owner: options.owner, names: cards }); return "Workspace cards: " + cards.join(" and "); }
    if (target) { options.open(target); return "Opened " + open![1] + "."; }
    if (toggle) {
      try { options.setting(toggle[1].toLowerCase(), toggle[2].toLowerCase() === "on"); }
      catch { return "The setting could not be saved on this device."; }
      return toggle[1] + " is " + toggle[2] + " on this device.";
    }
    const owner = options.owner;
    if (!owner || owner === "dev-user") return "Sign in to save a connection.";
    if (key) {
      const provider = key[1].toLowerCase();
      setCredential({ owner, provider });
      return "Paste the " + provider + " key in the secure credential field.";
    }
    if (connector || custom) {
      try {
        const url = new URL(connector ? connector[4] : custom![2]);
        if (url.username || url.password || url.search || url.hash) return "Use an HTTPS endpoint without embedded credentials or query parameters.";
        const label = connector ? connector[3] : custom![1];
        const kind = connector?.[2].toLowerCase() === "http" ? "http" : "mcp";
        if (custom || connector?.[1]) {
          setCredential({ owner, provider: label, endpoint: url.href, ...(connector ? { connectorKind: kind } : {}) });
          return "Paste the credential for " + label + " in the secure field.";
        }
        const result = await saveCustomConnectionFn({ data: { expectedOwnerId: owner, kind, label, url: url.href, auth: "none" } });
        if (live.current.owner !== owner) return "";
        return result.ok ? "Saved " + result.connection.label + ". Connection status: " + result.connection.state : result.error || "Connector could not be saved.";
      } catch { return "Connector could not be verified."; }
    }
    return null;
  }
  async function save(secret: string, request = credential) {
    setCredential(null);
    if (!request || live.current.halted || request.owner !== live.current.owner || !secret.trim()) return;
    try {
      if (request.connectorKind && request.endpoint) {
        const result = await saveCustomConnectionFn({ data: {
          expectedOwnerId: request.owner, kind: request.connectorKind, url: request.endpoint,
          label: request.provider, auth: "bearer", token: secret.trim(),
        } });
        if (live.current.owner === request.owner) options.notice(result.ok ? "Saved " + result.connection.label + ". Connection status: " + result.connection.state : result.error || "Connector could not be saved.");
        return;
      }
      const token = getBearerToken();
      const response = await fetch("/api/mind/providers", { method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
        body: JSON.stringify({ action: "save", expectedOwnerId: request.owner, label: request.provider, baseUrl: request.endpoint ?? providers.get(request.provider), apiKey: secret.trim() }) });
      const result = await response.json();
      if (live.current.owner === request.owner) options.notice(response.ok && result.saved ? "Provider key saved. Model discovery " + (result.discovery?.ok ? "succeeded." : "was unavailable.") : "Provider key could not be saved.");
    } catch { if (live.current.owner === request.owner) options.notice("Provider save outcome unknown. Check Connections before retrying."); }
  }
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    function routePaste(event: ClipboardEvent) {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.matches('form[data-mind-chat-composer] textarea, [aria-label="Intelligence message"], [aria-label="Coding task"], [aria-label="Ask EVE"], [aria-label="Ask Anything"]')) return;
      const value = event.clipboardData?.getData("text") ?? "";
      const provider = pastedProviderKey(value);
      if (!provider) return;
      event.preventDefault();
      event.stopPropagation();
      const { owner, halted, notice } = live.current;
      if (halted || !owner || owner === "dev-user") {
        notice(halted ? "Emergency stop is on." : "Sign in to save a provider key.");
        return;
      }
      void saveRef.current(value, { owner, provider });
    }
    document.addEventListener("paste", routePaste, true);
    return () => document.removeEventListener("paste", routePaste, true);
  }, []);
  const field = credential && credential.owner === options.owner && !options.halted && <div role="dialog" aria-label="Provider credential" className="fixed inset-x-4 top-8 z-[220] mx-auto max-w-md rounded-panel border border-line bg-surface p-4">
    {credential.endpoint && <p>Endpoint: {credential.endpoint}</p>}
    <label>Paste your {credential.provider} API key to save it
      <input autoFocus type="password" autoComplete="off" aria-label="Secure API key" className="mt-2 w-full border border-line bg-bg p-3" onPaste={event => {
        event.preventDefault(); event.stopPropagation(); void save(event.clipboardData.getData("text"));
      }} /></label>
    <button className="min-h-11 px-3" onClick={() => setCredential(null)}>Cancel</button>
  </div>;
  function cardsForReceipt(receipt: string) {
    if (!receipt.startsWith("Workspace cards: ") || options.halted) return null;
    const names = operatorCards("Show cards for " + receipt.slice("Workspace cards: ".length));
    return names.length ? <div aria-label="Saved workspace cards" className="flex gap-2">{names.map((name, index) =>
      <button key={index} className="min-h-11 rounded-panel border border-line px-3" onClick={() => {
        const target = operatorDestination(name);
        if (target) { setSelection(null); options.open(target); }
      }}>{name}</button>)}</div> : null;
  }
  return { execute, cardsForReceipt, field: <>{field}{selection && selection.owner === options.owner && !options.halted && <section aria-label="Workspace cards" className="fixed bottom-20 right-3 z-[190] flex gap-2 rounded-panel border border-line bg-surface p-3">
    {selection.names.map((name, index) => <button key={index} className="min-h-11 rounded-panel border border-line px-3" onClick={() => {
      const target = operatorDestination(name); setSelection(null); if (target) options.open(target);
    }}>{name}</button>)}
    <button aria-label="Dismiss cards" onClick={() => setSelection(null)}>Close</button>
  </section>}</> };
}
