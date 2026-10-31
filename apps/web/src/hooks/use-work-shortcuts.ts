import { useEffect, useRef } from "react";

/** Where typing is text: a shortcut there would take a letter the person meant to write. */
function typingIn(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * #651: the keyboard shortcuts of Work, as the Dust has them. Ctrl+K (⌘K on a Mac) goes to the search, and C opens
 * New Room. Neither fires while the person types in a field, nor while a dialog is open over Work.
 */
export function useWorkShortcuts(actions: {
  /** Whether it went to the search: without the field on the page, Ctrl+K stays the browser's. */
  onSearch: () => boolean;
  onNewRoom: () => void;
}) {
  // The latest actions, so the listener is added once.
  const latest = useRef(actions);
  latest.current = actions;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || typingIn(event.target)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const key = event.key.toLowerCase();
      if (key === "k" && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        if (latest.current.onSearch()) event.preventDefault();
      } else if (key === "c" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        latest.current.onNewRoom();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
