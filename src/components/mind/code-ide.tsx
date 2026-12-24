import { useEffect, useMemo, useRef, useState } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { python } from "@codemirror/lang-python";
import { canDebugFile } from "@/lib/mind/kimi/ide-capabilities";
import { codeEditorTheme, observeCodeEditorTheme } from "@/lib/mind/kimi/editor-theme";
import { inspectCodeBuffer, resolveKnownDependency, type CodeBufferSource } from "@/lib/mind/kimi/code-navigation";
import "./code-ide-navigation.css";
import { normalizeBuildSelection, type BuildEditorSelection } from "@/lib/mind/kimi/build-review";

type DebugCapability = { owner: string | undefined; generation: number; status: "checking" | "reported" | "unavailable" | "sign-in"; debug: boolean; reason: string };

function debuggerCapability(owner: string | undefined, generation: number, status: number, value: unknown): DebugCapability {
  if (status === 401) return { owner, generation, status: "sign-in", debug: false, reason: "Sign in to check debugger availability." };
  if (status >= 200 && status < 300 && value && typeof value === "object") {
    const body = value as Record<string, unknown>;
    if (body.ok === true && typeof body.debug === "boolean" && typeof body.reason === "string" && body.reason.trim()) return { owner, generation, status: "reported", debug: body.debug, reason: body.reason };
  }
  return { owner, generation, status: "unavailable", debug: false, reason: "Debugger availability could not be verified. Retry the check." };
}

type IdeFile = { path: string; bytes: number };

type TreeNode = {
  name: string;
  path: string;
  file: boolean;
  bytes?: number;
  children: TreeNode[];
};

function languageFor(path: string) {
  const name = path.toLowerCase();
  if (name.endsWith(".tsx") || name.endsWith(".jsx")) return javascript({ jsx: true, typescript: name.endsWith(".tsx") });
  if (name.endsWith(".ts") || name.endsWith(".js") || name.endsWith(".mjs")) return javascript({ typescript: name.endsWith(".ts") });
  if (name.endsWith(".json")) return json();
  if (name.endsWith(".md")) return markdown();
  if (name.endsWith(".css")) return css();
  if (name.endsWith(".html")) return html();
  if (name.endsWith(".py")) return python();
  return null;
}

function fileTree(files: IdeFile[]): TreeNode[] {
  const root: TreeNode[] = [];
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const parts = file.path.split("/").filter(Boolean);
    let level = root;
    let acc = "";
    parts.forEach((part, index) => {
      acc = acc ? `${acc}/${part}` : part;
      const fileNode = index === parts.length - 1;
      let node = level.find((item) => item.name === part && item.file === fileNode);
      if (!node) {
        node = { name: part, path: acc, file: fileNode, bytes: fileNode ? file.bytes : undefined, children: [] };
        level.push(node);
      }
      level = node.children;
    });
  }
  const foldersFirst = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => Number(a.file) - Number(b.file) || a.name.localeCompare(b.name));
    nodes.forEach((node) => foldersFirst(node.children));
  };
  foldersFirst(root);
  return root;
}

function TreeRows(props: { nodes: TreeNode[]; depth: number; selected: string; onOpen: (path: string) => void }) {
  return (
    <ul className="code-ide-tree">
      {props.nodes.map((node) => (
        <li key={`${node.file ? "f" : "d"}:${node.path}`}>
          {node.file ? (
            <button type="button" aria-current={node.path === props.selected ? "page" : undefined} className={node.path === props.selected ? "is-selected" : ""} style={{ paddingLeft: `${0.5 + props.depth * 0.75}rem` }} onClick={() => props.onOpen(node.path)}>
              {node.name}
            </button>
          ) : (
            <details open>
              <summary style={{ paddingLeft: `${0.5 + props.depth * 0.75}rem` }}>{node.name}</summary>
              <TreeRows nodes={node.children} depth={props.depth + 1} selected={props.selected} onOpen={props.onOpen} />
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

function HighlightedEditor(props: { path: string; text: string; disabled: boolean; jumpTo?: { from: number; to: number }; selection?: BuildEditorSelection; onSelectionChange?: (selection: BuildEditorSelection) => void; onChange: (value: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChange = useRef(props.onChange);
  onChange.current = props.onChange;
  const onSelectionChange = useRef(props.onSelectionChange);
  onSelectionChange.current = props.onSelectionChange;

  useEffect(() => {
    if (!host.current) return;
    const language = languageFor(props.path);
    const appearance = new Compartment();
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: props.text,
        selection: normalizeBuildSelection(props.selection, props.text.length),
        extensions: [
          lineNumbers(),
          appearance.of(codeEditorTheme(document.documentElement.dataset.theme === "light")),
          EditorView.editable.of(!props.disabled),
          EditorView.contentAttributes.of({ "aria-label": "Workspace file editor", "data-language": props.path.split(".").pop() || "text" }),
          ...(language ? [language] : []),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChange.current(update.state.doc.toString());
            if (update.selectionSet || update.docChanged) onSelectionChange.current?.({ anchor: update.state.selection.main.anchor, head: update.state.selection.main.head });
          }),
        ],
      }),
    });
    viewRef.current = view;
    view.scrollDOM.tabIndex = 0;
    view.scrollDOM.setAttribute("aria-label", "Workspace file editor scrolling area");
    const stopObservingTheme = observeCodeEditorTheme(document.documentElement, (light) => {
      view.dispatch({ effects: appearance.reconfigure(codeEditorTheme(light)) });
    });
    return () => {
      stopObservingTheme();
      view.destroy();
      viewRef.current = null;
    };
    // The path remounts the language. Text changes are applied by the next effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.path, props.disabled]);

  useEffect(() => {
    const editor = viewRef.current;
    if (!editor) return;
    const shown = editor.state.doc.toString();
    if (shown === props.text) return;
    editor.dispatch({ changes: { from: 0, to: shown.length, insert: props.text } });
  }, [props.text]);

  useEffect(() => {
    const editor = viewRef.current;
    if (!editor || !props.jumpTo) return;
    const from = Math.max(0, Math.min(props.jumpTo.from, editor.state.doc.length));
    const to = Math.max(from, Math.min(props.jumpTo.to, editor.state.doc.length));
    editor.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
    editor.focus();
  }, [props.jumpTo]);

  return <div ref={host} className="code-ide-editor" data-testid="code-ide-editor" />;
}

export function CodeIde(props: {
  ownerId?: string;
  projectId?: string | null;
  bufferSource?: CodeBufferSource;
  relatedFiles?: IdeFile[];
  onOpenRelated?: (path: string, source: CodeBufferSource) => void;
  files: IdeFile[];
  matches: string[];
  tabs: { id: string; path: string; workspace: string; cwd?: string }[];
  selectedId: string;
  onSelectTab: (id: string) => void;
  onOpenMatch: (path: string) => void;
  dirty: string[];
  selected: string;
  text: string;
  selection?: BuildEditorSelection;
  onSelectionChange?: (selection: BuildEditorSelection) => void;
  busy: boolean;
  notice: string | null;
  newName: string;
  onNewName: (value: string) => void;
  onCreate: () => void;
  onOpen: (path: string) => void;
  onCloseTab: (path: string) => void;
  onChange: (value: string) => void;
  onSave: () => void;
  onCheck: () => void;
}) {
  const tree = fileTree(props.files);
  const outline = useMemo(() => inspectCodeBuffer({ path: props.selected, text: props.text, revision: props.bufferSource?.revision }), [props.selected, props.text, props.bufferSource?.revision]);
  const [jump, setJump] = useState<{ id: string; bufferRevision: string; from: number; to: number; request: number }>();
  const navigate = (from: number, to: number) => setJump((current) => ({ id: props.selectedId, bufferRevision: outline.bufferRevision, from, to, request: (current?.request ?? 0) + 1 }));
  const dirty = props.selected !== "" && props.dirty.includes(props.selectedId);
  const [completions, setCompletions] = useState<string[]>([]);
  const [debugText, setDebugText] = useState("");
  const [toolNotice, setToolNotice] = useState("");
  const [breakLine, setBreakLine] = useState(3);
  const capabilityScope = useRef({ owner: props.ownerId, generation: 0 });
  if (capabilityScope.current.owner !== props.ownerId) capabilityScope.current = { owner: props.ownerId, generation: capabilityScope.current.generation + 1 };
  const [debugCapability, setDebugCapability] = useState<DebugCapability>({ owner: props.ownerId, generation: 0, status: "checking", debug: false, reason: "Checking debugger availability…" });
  const [debugCheckAttempt, setDebugCheckAttempt] = useState(0);
  const visibleDebugCapability = debugCapability.generation === capabilityScope.current.generation ? debugCapability : { status: "checking" as const, debug: false, reason: "Checking debugger availability…" };
  const [toolBusy, setToolBusy] = useState(false);
  const toolAttempt = useRef<AbortController | null>(null);
  const cursor = normalizeBuildSelection(props.selection, props.text.length)?.head ?? 0;
  const toolScope = JSON.stringify([props.ownerId ?? null, props.projectId ?? null, props.selectedId, props.selected, props.bufferSource?.workspace ?? null, props.bufferSource?.cwd ?? null, props.bufferSource?.revision ?? null]);
  const selection = useRef({ scope: toolScope, text: props.text, cursor, breakLine });
  selection.current = { scope: toolScope, text: props.text, cursor, breakLine };
  useEffect(() => {
    const controller = new AbortController(), generation = capabilityScope.current.generation;
    const current = () => !controller.signal.aborted && capabilityScope.current.generation === generation;
    setDebugCapability({ owner: props.ownerId, generation, status: "checking", debug: false, reason: "Checking debugger availability…" });
    void fetch("/api/mind/build/ide", {
      method: "POST", credentials: "include", headers: { "content-type": "application/json" },
      signal: controller.signal, body: JSON.stringify({ action: "capabilities", expectedOwnerId: props.ownerId }),
    }).then(async (response) => {
      const body: unknown = await response.json().catch(() => null);
      if (current()) setDebugCapability((previous) => current() ? debuggerCapability(props.ownerId, generation, response.status, body) : previous);
    }).catch(() => { if (current()) setDebugCapability((previous) => current() ? debuggerCapability(props.ownerId, generation, 0, null) : previous); });
    return () => controller.abort();
  }, [props.ownerId, debugCheckAttempt]);

  useEffect(() => {
    toolAttempt.current?.abort();
    toolAttempt.current = null;
    setToolBusy(false);
    setCompletions([]);
    setDebugText("");
    setToolNotice("");
    return () => { toolAttempt.current?.abort(); toolAttempt.current = null; };
  }, [toolScope]);
  // Results describe the buffer submitted to the tool, not subsequent edits.
  useEffect(() => { setCompletions([]); setDebugText(""); }, [props.text, cursor]);
  const debugAllowed = canDebugFile({
    capability: visibleDebugCapability.debug, selected: Boolean(props.selected),
    hosted: props.tabs.find((tab) => tab.id === props.selectedId)?.workspace === "hosted",
    dirty, busy: props.busy || toolBusy,
  });
  async function runTool(action: "complete" | "debug") {
    if (toolAttempt.current || !props.selected || props.busy || (action === "debug" && !debugAllowed)) return;
    const controller = new AbortController();
    toolAttempt.current = controller;
    const selected = { scope: toolScope, text: props.text, cursor, breakLine };
    const isCurrent = () => toolAttempt.current === controller && !controller.signal.aborted && selection.current.scope === selected.scope && selection.current.text === selected.text && (action === "complete" ? selection.current.cursor === selected.cursor : selection.current.breakLine === selected.breakLine);
    setToolBusy(true);
    setToolNotice(action === "debug" ? "Debugging the saved file…" : "Loading completions…");
    setCompletions([]);
    setDebugText("");
    const lines = props.text.slice(0, cursor).split("\n");
    try {
      const response = await fetch("/api/mind/build/ide", {
        method: "POST", credentials: "include", signal: controller.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(action === "complete"
          ? { action, path: props.selected, text: props.text, projectId: props.bufferSource?.workspace === "hosted" ? props.projectId : null, expectedOwnerId: props.ownerId, line: lines.length, column: lines.at(-1)?.length ?? 0 }
          : { action, path: props.selected, expectedOwnerId: props.ownerId, line: breakLine }),
      });
      const body = await response.json().catch(() => ({})) as { ok?: boolean; completions?: string[]; pausedLine?: number; locals?: Array<{ name: string; value: string }>; error?: string };
      if (!isCurrent()) return;
      if (!response.ok || !body.ok) { setToolNotice(body.error || "The editor tool did not complete."); return; }
      if (action === "complete") {
        if (!Array.isArray(body.completions) || !body.completions.every((item) => typeof item === "string")) { setToolNotice("The completion response could not be verified."); return; }
        setCompletions(body.completions);
        setToolNotice(body.completions.length ? "" : "No completions returned for the current buffer.");
      } else {
        if (!Number.isSafeInteger(body.pausedLine) || body.pausedLine! < 1 || !Array.isArray(body.locals) || !body.locals.every((item) => item && typeof item.name === "string" && typeof item.value === "string")) { setToolNotice("The debugger response could not be verified. Check the runtime before retrying."); return; }
        const locals = body.locals.map((item) => `${item.name} = ${item.value}`).join(", ");
        setDebugText(`Breakpoint reported at line ${body.pausedLine}${locals ? `. ${locals}` : ""}. Current debugger session status is unconfirmed.`);
        setToolNotice("");
      }
    } catch {
      if (isCurrent()) setToolNotice(action === "debug" ? "The debugger could not be reached. No pause was confirmed." : "The editor tool could not be reached. No completion was confirmed.");
    } finally {
      if (toolAttempt.current === controller) {
        toolAttempt.current = null;
        setToolBusy(false);
        if (selection.current.scope === selected.scope && (selection.current.text !== selected.text || (action === "complete" ? selection.current.cursor !== selected.cursor : selection.current.breakLine !== selected.breakLine))) setToolNotice("The buffer, cursor or breakpoint changed. Run the tool again for the current selection.");
      }
    }
  }

  return (
    <div className="code-ide" data-testid="code-ide">
      <aside aria-label="File tree">
        <form className="code-ide-new" onSubmit={(event) => { event.preventDefault(); props.onCreate(); }}>
          <input value={props.newName} onChange={(event) => props.onNewName(event.target.value)} placeholder="src/note.ts" aria-label="New file name" />
          <button type="submit">New</button>
        </form>
        {tree.length ? <TreeRows nodes={tree} depth={0} selected={props.selected} onOpen={props.onOpen} /> : <p className="code-ide-empty">Choose Browse to list the hosted workspace.</p>}
        {props.matches.map((path) => <button key={path} type="button" className="code-ide-match" onClick={() => props.onOpenMatch(path)}>Match: {path}</button>)}
      </aside>
      <section>
        <div className="code-ide-tabs" role="group" aria-label="Open files">
          {props.tabs.map(({ id, path, workspace, cwd }) => (
            <div key={id} className="code-ide-tab" title={`${workspace} ${cwd || ""} ${path}`}>
              <button type="button" aria-pressed={id === props.selectedId} aria-label={`${path} · ${workspace}${cwd ? ` · ${cwd}` : ""}${props.dirty.includes(id) ? " · unsaved changes" : ""}`} onClick={() => props.onSelectTab(id)}>
                {path.split("/").at(-1)}{props.dirty.includes(id) ? " •" : ""}
              </button>
              <button type="button" aria-label={`Close ${path} · ${workspace}${cwd ? ` · ${cwd}` : ""}`} onClick={() => props.onCloseTab(id)}>×</button>
            </div>
          ))}
          {!props.tabs.length ? <span className="code-ide-empty">No file open</span> : null}
        </div>
        {props.selected ? (
          <HighlightedEditor key={props.selectedId} path={props.selected} text={props.text} jumpTo={jump?.id === props.selectedId && jump.bufferRevision === outline.bufferRevision ? jump : undefined} selection={props.selection} onSelectionChange={props.onSelectionChange} disabled={props.busy} onChange={props.onChange} />
        ) : (
          <p className="code-ide-empty">Select a file from the tree.</p>
        )}
        {props.selected && <details className="code-ide-navigation">
          <summary>Symbols and dependencies · current buffer</summary>
          <p>{outline.detail}</p>
          <p className="break-all">Workspace: {props.bufferSource?.workspace ?? "not recorded"}{props.bufferSource?.cwd ? ` · ${props.bufferSource.cwd}` : ""}. Reviewed file revision: {outline.savedRevision ?? "not recorded"}. {dirty ? "Showing unsaved draft syntax." : "Showing the last loaded buffer."}</p>
          {outline.status === "parsed" && <>
            <h4>Definitions ({outline.symbols.length})</h4>
            {outline.symbols.length ? <ul>{outline.symbols.map((symbol) => <li key={`${symbol.kind}:${symbol.from}`}><button type="button" onClick={() => navigate(symbol.from, symbol.to)}>{symbol.name} · {symbol.kind}{symbol.exported ? " · exported" : ""} · line {symbol.line}</button></li>)}</ul> : <p>No supported declaration nodes were found.</p>}
            <h4>Declared module relationships ({outline.dependencies.length})</h4>
            <p>Opening is limited to matching files already loaded or listed for this buffer's workspace. Package aliases and runtime resolution require separate analysis.</p>
            <ul>{outline.dependencies.map((dependency) => {
              const resolved = resolveKnownDependency(props.selected, dependency, props.relatedFiles ?? []);
              return <li key={`${dependency.kind}:${dependency.from}`}><button type="button" onClick={() => navigate(dependency.from, dependency.to)}>{dependency.specifier} · {dependency.kind} · line {dependency.line}</button>{resolved.status === "resolved" && props.bufferSource && props.onOpenRelated ? <button type="button" disabled={props.busy} onClick={() => props.onOpenRelated?.(resolved.path, props.bufferSource!)}>Open {resolved.path}</button> : <span>{resolved.status === "unavailable" ? resolved.reason : "The source workspace is unavailable."}</span>}</li>;
            })}</ul>
          </>}
        </details>}
        <div className="code-ide-status">
          <button type="button" disabled={!props.selected || props.busy || !dirty} onClick={props.onSave}>{props.busy ? "Saving…" : "Save reviewed file"}</button>
          {props.selected && <button type="button" disabled={props.busy} onClick={props.onCheck}>Check disk copy</button>}
          <span>{props.selected ? `${props.selected} · ${props.text.split("\n").length} lines · ${dirty ? "Unsaved" : "Matches last read or verified save"}` : "No file selected"}</span>
        </div>
        <div className="code-ide-tools">
          <button type="button" disabled={!props.selected || props.busy || toolBusy} onClick={() => void runTool("complete")}>Complete</button>
          <label>
            Breakpoint line
            <input aria-label="Breakpoint line" type="number" min={1} value={breakLine} onChange={(event) => setBreakLine(Number(event.target.value) || 1)} />
          </label>
          <button type="button" disabled={!debugAllowed} title={visibleDebugCapability.reason} onClick={() => void runTool("debug")}>Debug</button>
        </div>
        {!visibleDebugCapability.debug ? <p className="code-ide-empty" role="status">{visibleDebugCapability.reason}</p> : null}
        {visibleDebugCapability.status === "unavailable" && <button type="button" className="min-h-11 px-3 text-sm" onClick={() => setDebugCheckAttempt((attempt) => attempt + 1)}>Retry debugger check</button>}
        {completions.length || debugText || toolNotice ? <div className="code-ide-results">
          {completions.length ? <ul data-testid="completions">{completions.map((name) => <li key={name}>{name}</li>)}</ul> : null}
          {debugText ? <p data-testid="debug-pause">{debugText}</p> : null}
          {toolNotice ? <p role="status">{toolNotice}</p> : null}
        </div> : null}
        {props.notice ? <p className="code-ide-empty" role="status">{props.notice}</p> : null}
      </section>
    </div>
  );
}
