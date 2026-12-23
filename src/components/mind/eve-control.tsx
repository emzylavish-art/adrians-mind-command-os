import { useEffect, useRef, useState } from "react";
import { CONSULT_MODEL_KEY, type ConsultModule } from "@/lib/mind/model-consult";
import { getBearerToken } from "@/lib/auth/client";
import { callCustomConnectionFn, listCustomConnectionsFn, saveCustomConnectionFn } from "@/lib/mind/custom-connection-fns";
import { operatorDestination, readDestination, describeDestination, operatorCards, pastedProviderKey } from "@/lib/mind/eve-operator";

import { SETTINGS_PANES, type SettingsPane } from "@/lib/mind/app-location";

import { describeConnectedTools, OPERATOR_RECIPES_KEY, operatorTool, readOperatorRecipes, reusableCommand, selectConnectedTool } from "@/lib/mind/operator-tools";
import { readOperatorService } from "@/lib/mind/server";
import { nativeReadCommands } from "@/lib/mind/native-connector-read";
import type { PublicAiProvider } from "@/lib/mind/ai-provider-config.server";
import type { PreferenceStorage } from "@/lib/mind/account-preferences";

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

export function operatorModelControls({ consultModules, consultModel, consultHelpers, toggleConsultHelper, chooseConsultModel, preferenceStorage }: {
  consultModules: ConsultModule[];
  consultModel: string | null;
  consultHelpers: string[];
  toggleConsultHelper: (id: string) => void;
  chooseConsultModel: (id: string) => void;
  preferenceStorage: PreferenceStorage;
}) {
  return {
    models: () => [
      "Selected synthesizer: " + (consultModules.find(model => model.id === consultModel)?.label ?? "none"),
      "Selected helpers: " + consultHelpers.length + " of 8 maximum",
      ...consultModules.filter(model => model.connected).map(model => model.label + (consultHelpers.includes(model.id) ? " · helper" : "")),
    ].join("\n"),
    chooseModel(action: "answer" | "add" | "remove", name: string) {
      const matches = consultModules.filter(model => model.connected && [model.id, model.label].some(value => value.toLowerCase() === name.toLowerCase()));
      if (matches.length !== 1) return "Use one exact connected model name from “list orchestrator models”.";
      const { id, label } = matches[0];
      if (action === "answer") {
        if (consultHelpers.includes(id)) toggleConsultHelper(id);
        chooseConsultModel(id);
        if (preferenceStorage.getItem(CONSULT_MODEL_KEY) !== id) return "The synthesizer selection could not be saved.";
        return "Selected " + label + " to synthesize the answer in Orchestrator mode.";
      }
      if (consultModel === id) return "This model is the selected synthesizer. Choose a different helper.";
      const selected = consultHelpers.includes(id);
      if (selected === (action === "add")) return selected ? label + " is already selected." : label + " is already unselected.";
      if (!selected && consultHelpers.length >= 8) return "Remove a helper before adding another.";
      toggleConsultHelper(id);
      const saved = JSON.parse(preferenceStorage.getItem("amcos.consult.helpers.v1") || "[]");
      if (!Array.isArray(saved) || saved.includes(id) !== (action === "add")) return "The helper selection could not be saved.";
      return (action === "add" ? "Selected " : "Removed ") + label + (action === "add" ? " as a helper." : " from the helpers.");
    },
  };
}

export function useEveControl(options: {
  owner: string | null | undefined; halted: boolean;
  open: (target: NonNullable<ReturnType<typeof operatorDestination>>) => void;
  index: import("@/lib/mind/palette").PaletteSearchIndex | null;
  totals: { projects: number; runs: number; schedules: number };
  search: (query: string, open: boolean) => string;
  pane: (target: SettingsPane) => void;
  storage: PreferenceStorage;
  models: () => string;
  chooseModel: (action: "answer" | "add" | "remove", name: string) => string;
  onProviderSaved: (provider: PublicAiProvider) => void;
  github: (text: string, owner: string) => Promise<string>;
  web: (query: string) => Promise<string>;
  mcp: (text: string) => Promise<string>;
  notion: (text: string, workspaceId?: string, chatId?: string) => Promise<string>;
  setting: (name: string, enabled: boolean) => void;
  notice: (message: string) => void;
}) {
  const [credential, setCredential] = useState<CredentialRequest | null>(null);
  const credentialSaving = useRef(false);
  const composerFlight = useRef<{ owner: typeof options.owner; token: object } | null>(null);
  const [selection, setSelection] = useState<{ owner: typeof options.owner; names: string[] } | null>(null);
  const live = useRef(options);
  live.current = options;
  if (composerFlight.current && composerFlight.current.owner !== options.owner) composerFlight.current = null;
  async function runTool(action: NonNullable<ReturnType<typeof operatorTool>>, notionWorkspaceId?: string) {
    if (action.kind === "invalid") return action.message;
    const owner = options.owner;
    if (!owner || owner === "dev-user") return "Sign in to use workspace tools.";
    try {
      if (action.kind === "github") return await options.github(action.text, owner);
      if (action.kind === "web") return await options.web(action.query);
      if (action.kind === "native-read") {
        const result = await readOperatorService({ data: { owner, request: action.request, notionWorkspaceId } });
        return result.text;
      }
      const { connections } = await listCustomConnectionsFn();
      if (owner !== live.current.owner || live.current.halted) return "Workspace access changed.";
      if (action.kind === "connections") {
        const found=describeConnectedTools(connections,action.query);
        return ["Built in: GitHub, Web Search and authorized native reads. Say call tool NAME on CONNECTION, or find connected tools for a search term.",
          "Native reads: " + nativeReadCommands.join("; "),
          found.matched+" matching saved tool definitions of "+found.total+". Showing "+found.rows.length+". Discovery does not execute a tool.",
          ...found.rows.map(row=>row.connection+" · "+row.tool+" · "+(!row.ready?"not callable":row.review?"review required":"read setup available"))].join("\n");
      }
      if (action.kind === "connected") {
        const selected = selectConnectedTool(action, connections);
        if (!selected.ok) return selected.message;
        const { row, operation, readOnly } = selected;
        if (!operation.compatible && operation.compatible !== undefined) return "Open Connections to refresh this tool. Nothing was called.";
        if (!row.revision) return "Open Connections to refresh this tool. Nothing was called.";
        const uuid = /^[0-9a-f-]{36}$/i.test(row.id);
        if (row.kind === "mcp" && uuid && /^[A-Za-z0-9_-]+$/.test(operation.name)) {
          return await options.mcp(`call mcp tool ${operation.name} on server ${row.id} ${JSON.stringify(action.args)}`.trim())
            || "Review the connected tool call. Nothing else was started.";
        }
        if (!readOnly && !action.confirmed) {
          const args = Object.keys(action.args).length ? " " + JSON.stringify(action.args) : "";
          return `Confirm this write before it runs: confirm call tool ${operation.name} on ${row.label}${args}. Nothing was called.`;
        }
        const result = await callCustomConnectionFn({ data: { expectedOwnerId: owner, id: row.id, operation: operation.name, args: action.args, expectedRevision: row.revision, confirmed: !readOnly } });
        return result.text;
      }
      const httpRows = connections.filter(row => row.kind === "http" && row.enabled !== false);
      const byLabel = httpRows.filter(row => row.label.toLowerCase() === action.name.toLowerCase());
      const byOperation = httpRows.filter(row => row.operations.some(tool => tool.compatible !== false && tool.name.toLowerCase() === action.name.toLowerCase()));
      const matches = byLabel.length ? byLabel : byOperation;
      if (matches.length !== 1) return "Use the exact name of one enabled HTTP connection.";
      const row = matches[0];
      const operation = row.operations.find(tool => tool.compatible !== false && tool.name.toLowerCase() === action.name.toLowerCase()) ?? row.operations.find(tool => tool.compatible !== false);
      if (row.method !== "GET") return operation ? `Confirm this write before it runs: confirm call tool ${operation.name} on ${row.label}. Nothing was called.` : "Review this write in Connections before running it.";
      if (!operation?.compatible || !row.revision) return "Open Connections to refresh this tool.";
      const result = await callCustomConnectionFn({ data: { expectedOwnerId: owner, id: row.id, operation: operation.name, args: action.args, expectedRevision: row.revision } });
      return result.text;
    } catch { return "The tool response could not be verified. The outcome may be unknown; check the connection and activity before retrying."; }
  }

  async function execute(raw: string, scope?: { notionWorkspaceId?: string; chatId?: string }): Promise<string | null> {
    const create = /^create (?:a )?tool ([a-z0-9][a-z0-9 -]{0,59}) (?:to|using) (.+)$/i.exec(raw.trim());
    const saved = /^(?:use|run) (?:saved|my) tool ([a-z0-9][a-z0-9 -]{0,59})$/i.exec(raw.trim());
    const forget = /^remove saved tool ([a-z0-9][a-z0-9 -]{0,59})$/i.exec(raw.trim());
    const show = /^(?:list|show) (?:my )?saved tools[.!?]?$/i.test(raw.trim());
    const notionRequest = /\bnotion\b/i.test(raw) && /\b(search|find|read|open|show|append|add|update|write)\b/i.test(raw);
    if (notionRequest) {
      if (options.halted) return "Emergency stop is on. Notion was not called.";
      if (!options.owner || options.owner === "dev-user") return "Sign in to use the owner-scoped Notion connection.";
      return options.notion(raw, scope?.notionWorkspaceId, scope?.chatId);
    }
    const action = operatorTool(raw);
    if (create || saved || show || action || forget) {
      if (options.halted) return "Emergency stop is on.";
      const owner = options.owner;
      if (action) {
        const result = await runTool(action, scope?.notionWorkspaceId);
        return owner === live.current.owner ? result : "";
      }
      if (!owner || owner === "dev-user") return "Sign in to save or run reusable tools.";
      try {
        const recipes = readOperatorRecipes(options.storage.getItem(OPERATOR_RECIPES_KEY));
        if (show) return Object.keys(recipes).length ? "Saved tools: " + Object.keys(recipes).join(", ") : "No tools have been saved on this device.";
        const name = (create?.[1] ?? saved?.[1] ?? forget![1]).trim().toLowerCase();
        if (forget) {
          if (!Object.hasOwn(recipes, name)) return "No saved tool named " + name + ".";
          delete recipes[name];
          options.storage.setItem(OPERATOR_RECIPES_KEY, JSON.stringify(recipes));
          return "Removed saved tool " + name + ".";
        }
        if (saved) {
          const command = Object.hasOwn(recipes, name) ? operatorTool(recipes[name]) : null;
          const result = command ? await runTool(command) : "No saved tool named " + name + ".";
          return owner === live.current.owner ? result : "";
        }
        if (!create || !reusableCommand(create[2])) return "A reusable tool can list GitHub repositories, read an exact GitHub file, search the web, list connected tools, or call one advertised tool. Writes still require confirmation.";
        if (Object.hasOwn(recipes, name)) return "That tool name is taken. Choose a new name.";
        if (Object.keys(recipes).length >= 30) return "This device has 30 saved tools.";
        options.storage.setItem(OPERATOR_RECIPES_KEY, JSON.stringify({ ...recipes, [name]: create[2] }));
        return "Saved tool " + name + ". Say “run saved tool " + name + "” to use it.";
      } catch { return "The saved tool could not be accessed on this device."; }
    }
    const text = raw.trim().replace(/[.!?]$/, "");
    if (/^(?:show|list) (?:orchestrator )?(?:models|model helpers)$/i.test(text)) return options.models();
    const model = /^(set synthesizer to|add model helper|remove model helper) (.{1,200})$/i.exec(text);
    if (model) {
      if (options.halted) return "Emergency stop is on.";
      const command = model[1].toLowerCase();
      try { return options.chooseModel(command.startsWith("set") ? "answer" : command.startsWith("add") ? "add" : "remove", model[2]); }
      catch { return "The model selection could not be verified."; }
    }
    if (/^(?:show|create) tool cards$/i.test(text)) {
      if (options.halted) return "Emergency stop is on.";
      const names = ["Tools", "Connectors"];
      setSelection({ owner: options.owner, names });
      return "Workspace cards: " + names.join(" and ");
    }
    if (/^(?:eve[, ]+)?(?:where are you(?: from| running)?|where do you come from|who are you|what are you)$/i.test(text)) {
      return /^.*where/i.test(text) ? "I am inside Adrian Mind OS, the platform you built." : "I am Adrian’s Mind OS.";
    }
    if (/^(?:show|list) (?:workspace|operator) commands$/i.test(text)) {
      return "Open a workspace or named settings pane. Find workspace item NAME, or open workspace item EXACT NAME. Show cards for one or two workspaces. Turn dictation, live dictation, dictation history, read aloud, reduced motion, higher contrast or comfortable reading spacing on or off. Add a provider, HTTP connector or MCP connector by name and HTTPS endpoint. Say list connected tools, then call tool NAME. Confirm a write before it runs.";
    }
    const open = /^(?:please )?(?:open|go to|take me to) (?:the )?(.+)$/i.exec(text);
    const target = open && operatorDestination(open[1]);
    const search = /^(find|open) workspace item (.{1,200})$/i.exec(text);
    const pane = open && SETTINGS_PANES.find(name => open[1].toLowerCase() === name + " settings");
    const suffix = /^(?:turn|switch) (dictation|read aloud|dictation history|live dictation|reduced motion|higher contrast|comfortable reading spacing|orchestrator) (on|off)$/i.exec(text);
    const prefix = /^(?:turn|switch) (on|off) (dictation|read aloud|dictation history|live dictation|reduced motion|higher contrast|comfortable reading spacing|orchestrator)$/i.exec(text);
    const toggle = suffix ?? (prefix && [text, prefix[2], prefix[1]]);
    const key = /^(?:add|save|connect|set up) (?:my )?(openai|xai|anthropic|gemini|openrouter)(?: api key| key)?$/i.exec(text);
    const custom = /^add provider (.{1,80}?) (https:\/\/\S+)$/i.exec(text);
    const connector = /^add (authenticated )?(mcp|http) connector (.{1,80}?) (https:\/\/\S+)$/i.exec(text);
    const cards = operatorCards(raw);
    if (/^(?:list|show) (?:my |available )?mcp tools[.!?]?$/i.test(text) || /^(?:call|use|run) mcp tool [a-z0-9_-]+/i.test(text)) {
      if (options.halted) return "Emergency stop is on.";
      return options.mcp(raw.trim());
    }
    const read = readDestination(text);
    if (read) {
      if (options.halted) return "Emergency stop is on.";
      if (!options.owner || options.owner === "dev-user") return "Sign in to read your workspace.";
      const summary = describeDestination(read, options.index, options.totals, options.halted);
      if (summary !== null) return summary;
      // External desks keep their own sessions. Only a configured owner-scoped read connection can supply records here.
      const owner = options.owner;
      const label = read === "wrapper" ? "GPT Wrapper" : read === "command" ? "Home" : read;
      const result = await runTool({ kind: "http", name: label, args: {} });
      if (live.current.owner !== owner || live.current.halted) return "";
      return result === "Use the exact name of one enabled HTTP connection."
        ? "Open " + label + " to view the desk, or configure one enabled GET connection named " + label + " to read its data in Chat."
        : result;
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
  async function executeComposer(raw: string, scope?: { notionWorkspaceId?: string; chatId?: string }) {
    const owner = options.owner;
    if (composerFlight.current?.owner === owner) return { status: "busy" as const };
    const token = {};
    composerFlight.current = { owner, token };
    try {
      const receipt = await execute(raw, scope);
      return live.current.owner === owner && composerFlight.current?.token === token ? { status: "result" as const, receipt } : { status: "stale" as const };
    } catch {
      return live.current.owner === owner && composerFlight.current?.token === token ? { status: "error" as const } : { status: "stale" as const };
    } finally {
      if (composerFlight.current?.token === token) composerFlight.current = null;
    }
  }

  async function executeWork(raw: string): Promise<string | null> {
    const attempt = await executeComposer(raw);
    if (attempt.status === "result") return attempt.receipt;
    if (attempt.status === "busy") return "The previous command is still being checked. Your task is unchanged.";
    if (attempt.status === "error") return "The command outcome could not be confirmed. Check activity before retrying; your task is unchanged.";
    return ""; // Stop the old owner's Work flow without displaying its result.
  }

  async function save(secret: string, request = credential) {
    if (!request || live.current.halted || request.owner !== live.current.owner || !secret.trim() || credentialSaving.current) return;
    credentialSaving.current = true;
    setCredential(null);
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
      if (live.current.owner === request.owner && response.ok && result.saved && result.provider?.id) live.current.onProviderSaved(result.provider);
      if (live.current.owner === request.owner) options.notice(response.ok && result.saved ? "Provider key saved. Model discovery " + (result.discovery?.ok ? "succeeded." : "was unavailable.") : "Provider key could not be saved.");
    } catch { if (live.current.owner === request.owner) live.current.notice("Provider save outcome unknown. Check Connections before retrying."); }
    finally { credentialSaving.current = false; }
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
  const field = credential && credential.owner === options.owner && !options.halted && <div role="dialog" aria-modal="true" aria-label="Provider credential" className="fixed inset-x-4 top-8 z-[220] mx-auto max-w-md rounded-panel border border-line bg-surface p-4">
    {credential.endpoint && <p>Endpoint: {credential.endpoint}</p>}
    <form onSubmit={event => {
      event.preventDefault();
      event.stopPropagation();
      const form = event.currentTarget;
      const value = new FormData(form).get("secret");
      form.reset();
      if (typeof value === "string" && value.trim()) void save(value, credential);
    }}>
      <label>Enter or paste your {credential.provider} API key
        <input autoFocus required type="password" name="secret" autoComplete="off" aria-label="Secure API key" className="mt-2 w-full border border-line bg-bg p-3" />
      </label>
      <p className="mt-2 text-xs text-muted">Save sends the key only to the selected provider or connection configuration. It is not a chat message.</p>
      <div className="mt-3 flex gap-2">
        <button type="submit" className="min-h-11 rounded-panel bg-accent px-3 text-sm font-semibold text-accent-ink">Save key</button>
        <button type="button" className="min-h-11 px-3" onClick={() => setCredential(null)}>Cancel</button>
      </div>
    </form>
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
  return { execute, executeComposer, executeWork, isToolRequest: (text: string) => Boolean(readDestination(text) || operatorTool(text) || (/\bnotion\b/i.test(text) && /\b(search|find|read|open|show|append|add|update|write)\b/i.test(text)) || /^(?:create (?:a )?tool |(?:list|show|run|use|remove) (?:my )?saved tools?\b)/i.test(text)), cardsForReceipt, field: <>{field}{selection && selection.owner === options.owner && !options.halted && <section aria-label="Workspace cards" className="fixed bottom-20 right-3 z-[190] flex gap-2 rounded-panel border border-line bg-surface p-3">
    {selection.names.map((name, index) => <button key={index} className="min-h-11 rounded-panel border border-line px-3" onClick={() => {
      const target = operatorDestination(name); setSelection(null); if (target) options.open(target);
    }}>{name}</button>)}
    <button aria-label="Dismiss cards" onClick={() => setSelection(null)}>Close</button>
  </section>}</> };
}
