/** Clicking the transcript focuses it, while preserving interactive and nested scrolling controls. */
export function focusTranscript(event: { target: EventTarget | null; currentTarget: HTMLDivElement }) {
  const target = event.target;
  if (target instanceof Element) {
    if (target.closest("button, a, input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='menu'], [role='menuitem'], [role='tab'], [role='slider'], [role='textbox'], summary")) return;
    const nested = target.closest("pre, .md-table-wrap") as HTMLElement | null;
    if (nested && event.currentTarget.contains(nested)) {
      nested.focus({ preventScroll: true });
      return;
    }
  }
  event.currentTarget.focus({ preventScroll: true });
}

/** Arrow, page, Home and End keys use the browser's native scrolling; only retain the jump-to-latest shortcut. */
export function isTranscriptJumpToLatest(event: { defaultPrevented: boolean; key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; target: EventTarget | null; preventDefault(): void }): boolean {
  if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key !== "End") return false;
  const target = event.target;
  if (target instanceof Element && target.closest("button, a, input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='menu'], [role='menuitem'], [data-shortcut-capture='true'], [role='textbox']")) return false;
  event.preventDefault();
  return true;
}
