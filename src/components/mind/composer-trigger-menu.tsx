import { useCallback, useEffect, useRef, useState } from "react";
import { AtSign, Sparkles } from "lucide-react";
import {
  applyComposerTriggerSelection,
  detectComposerTrigger,
  filterComposerTriggers,
  type ActiveTriggerMatch,
  type ComposerTriggerItem,
} from "@/lib/mind/composer-triggers";

interface OverlayState {
  textarea: HTMLTextAreaElement;
  match: ActiveTriggerMatch;
  items: ComposerTriggerItem[];
  activeIndex: number;
  left: number;
  bottom: number;
  width: number;
}

function setReactTextareaValue(textarea: HTMLTextAreaElement, nextText: string, nextCursor: number) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (setter) setter.call(textarea, nextText);
  else textarea.value = nextText;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  textarea.focus();
  try {
    textarea.setSelectionRange(nextCursor, nextCursor);
  } catch {
    // Ignore selection errors on detached inputs.
  }
}

/**
 * Global non-invasive `/` (Skills & Commands) and `@` (Mentions & Tools) picker
 * attached to every composer `<textarea>` inside `#mind-workspace` (Home, Chat,
 * Work/Build, and Intelligence) without adding hooks to command-app.tsx or chat-pane.tsx.
 */
export function ComposerTriggerMenu() {
  const [overlay, setOverlay] = useState<OverlayState | null>(null);
  const overlayRef = useRef<OverlayState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  overlayRef.current = overlay;

  const refreshFromTextarea = useCallback((textarea: HTMLTextAreaElement | null) => {
    if (!textarea || !textarea.closest("#mind-workspace")) {
      setOverlay(null);
      return;
    }
    const cursor = textarea.selectionStart ?? textarea.value.length;
    const match = detectComposerTrigger(textarea.value, cursor);
    if (!match) {
      setOverlay(null);
      return;
    }
    const items = filterComposerTriggers(match.mode, match.query, 6);
    if (items.length === 0) {
      setOverlay(null);
      return;
    }
    const rect = textarea.getBoundingClientRect();
    const vw = window.innerWidth;
    const width = Math.min(Math.max(rect.width, 280), Math.min(420, vw - 24));
    const left = Math.max(12, Math.min(rect.left, vw - width - 12));
    const bottom = Math.max(12, window.innerHeight - rect.top + 8);
    setOverlay((prev) => ({
      textarea,
      match,
      items,
      activeIndex:
        prev && prev.match.mode === match.mode && prev.activeIndex < items.length ? prev.activeIndex : 0,
      left,
      bottom,
      width,
    }));
  }, []);

  const chooseItem = useCallback((item: ComposerTriggerItem) => {
    const current = overlayRef.current;
    if (!current) return;
    const { nextText, nextCursor } = applyComposerTriggerSelection(
      current.textarea.value,
      current.match,
      item,
    );
    setOverlay(null);
    setReactTextareaValue(current.textarea, nextText, nextCursor);
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;

    const onInputOrClick = (event: Event) => {
      const target = event.target;
      if (target instanceof HTMLTextAreaElement) {
        refreshFromTextarea(target);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const current = overlayRef.current;
      if (!current) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setOverlay(null);
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setOverlay((prev) =>
          prev ? { ...prev, activeIndex: (prev.activeIndex + 1) % prev.items.length } : null,
        );
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setOverlay((prev) =>
          prev
            ? { ...prev, activeIndex: (prev.activeIndex - 1 + prev.items.length) % prev.items.length }
            : null,
        );
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !event.altKey)) {
        const picked = current.items[current.activeIndex];
        if (picked) {
          event.preventDefault();
          event.stopPropagation();
          chooseItem(picked);
        }
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (overlayRef.current?.textarea.contains(target)) return;
      setOverlay(null);
    };

    document.addEventListener("input", onInputOrClick, true);
    document.addEventListener("keyup", onInputOrClick, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("input", onInputOrClick, true);
      document.removeEventListener("keyup", onInputOrClick, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [chooseItem, refreshFromTextarea]);

  if (!overlay) return null;

  const isSlash = overlay.match.mode === "slash";

  return (
    <div
      ref={menuRef}
      className="mind-composer-trigger-menu"
      data-testid="composer-trigger-menu"
      data-trigger-mode={overlay.match.mode}
      role="listbox"
      aria-label={isSlash ? "Skills and slash commands" : "Mentions and connected tools"}
      style={{
        left: `${overlay.left}px`,
        bottom: `${overlay.bottom}px`,
        width: `${overlay.width}px`,
      }}
    >
      <div className="mind-composer-trigger-menu__header">
        <span>{isSlash ? "Skills & Commands" : "Mentions & Tools"}</span>
        <span className="mind-composer-trigger-menu__hint">Enter / Tab</span>
      </div>
      <div className="mind-composer-trigger-menu__list">
        {overlay.items.map((item, index) => {
          const active = index === overlay.activeIndex;
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={active}
              className={`mind-composer-trigger-item${active ? " is-active" : ""}`}
              data-testid={`composer-trigger-item-${item.id}`}
              onMouseEnter={() => setOverlay((prev) => (prev ? { ...prev, activeIndex: index } : null))}
              onMouseDown={(event) => {
                event.preventDefault();
                chooseItem(item);
              }}
            >
              <span className="mind-composer-trigger-item__icon" aria-hidden="true">
                {isSlash ? <Sparkles size={15} /> : <AtSign size={15} />}
              </span>
              <span className="mind-composer-trigger-item__body">
                <span className="mind-composer-trigger-item__label">{item.label}</span>
                <span className="mind-composer-trigger-item__desc">{item.description}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
