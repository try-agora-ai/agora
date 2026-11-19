import { type RefObject, useEffect, useRef } from "react";

/** The heading's text without what is hidden from assistive technology: a face's initials beside a name (ADR-0137). */
function spokenText(heading: Element) {
  const copy = heading.cloneNode(true);
  if (!(copy instanceof Element)) return heading.textContent;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent;
}

/**
 * #475 (WCAG 2.4.2): the tab is named after the page, "<title> · Agora", where the title is the first `h1` of `main`:
 * what the person sees, so it follows a Room renamed and never names one they cannot see. While a page has no title
 * yet (its chunk on its way), the tab keeps the name it had.
 */
export function usePageTitle(main: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = main.current;
    if (element === null) return;
    const name = () => {
      const heading = element.querySelector("h1");
      if (heading) document.title = `${spokenText(heading)} · Agora`;
    };
    name();
    const observer = new MutationObserver(name);
    observer.observe(element, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, [main]);
}

/**
 * #475: a move to another page, not the opening of the app, takes the focus to the page's title, so a screen reader
 * says where the person is; on an editor (`data-editor`), as a Room's composer (#108), to its first field. A page that
 * shows later (its chunk, its reading) takes it when it does.
 */
export function usePageFocus(main: RefObject<HTMLElement | null>, path: string) {
  const opened = useRef(path);
  useEffect(() => {
    const element = main.current;
    if (element === null || path === opened.current) return;
    const page: HTMLElement = element;
    const observer = new MutationObserver(() => settle());
    function settle() {
      const editor = page.querySelector("[data-editor]");
      const target = editor ? editor.querySelector<HTMLElement>("input, textarea") : page.querySelector("h1");
      if (!target) return;
      observer.disconnect();
      // Focusable from a script only, so Tab does not stop on it.
      if (!editor) target.tabIndex = -1;
      target.focus();
    }
    observer.observe(element, { subtree: true, childList: true });
    settle();
    return () => observer.disconnect();
  }, [main, path]);
}
