import { type RefObject, useEffect, useRef } from "react";

type Options = {
  /** The seq of the message the Room's link opens at; `undefined` for a Room opened at its end. */
  openAt: number | undefined;
  /** Whether the history is on screen, which the way to the message starts from. */
  loaded: boolean;
  /** The way to a message the conversation already has for quotes: it loads the history down to it and marks it. */
  goTo: (seq: number, holdMs?: number) => Promise<void>;
  highlighted: number | null;
  /** Whether the scroll under way is still the way to the message, not the person's. */
  travelling: () => boolean;
  conversation: RefObject<HTMLElement | null>;
  /** How close to the end counts as the end. */
  atEndPx: number;
  /** The highest seq that has shown since the message did; `Infinity` once the person reached the end. */
  onShownUpTo: ((seq: number) => void) | undefined;
};

// #1233: "for a few seconds", longer than a quote's request (#19), so the person finds it after the page opens.
const LINK_HIGHLIGHT_MS = 3_000;

/**
 * #1233: a Room opened by a message's link goes to that message once its history is on screen, and tells how far
 * down the person has seen since, so what comes after and never showed is not read.
 */
export function useMessageLink({
  openAt,
  loaded,
  goTo,
  highlighted,
  travelling,
  conversation,
  atEndPx,
  onShownUpTo,
}: Options) {
  const started = useRef(false);
  const arrived = useRef(false);
  // Read through a ref: the way to a message is a new function on every render.
  const goToRef = useRef(goTo);
  goToRef.current = goTo;
  useEffect(() => {
    if (openAt === undefined || !loaded || started.current) return;
    started.current = true;
    void goToRef.current(openAt, LINK_HIGHLIGHT_MS);
  }, [openAt, loaded]);

  /** What is on screen now counts as shown, once the message was reached and the scroll to it ended. */
  function measure() {
    const element = conversation.current;
    if (!arrived.current || travelling() || !element) return;
    const bottom = element.getBoundingClientRect().bottom;
    let upTo = 0;
    let last = 0;
    for (const line of element.querySelectorAll<HTMLElement>("[data-seq]")) {
      const seq = Number(line.dataset.seq);
      last = Math.max(last, seq);
      if (line.getBoundingClientRect().top < bottom) upTo = Math.max(upTo, seq);
    }
    // Near the end is not the end: the person has seen it only once the last line of the log has shown.
    const atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < atEndPx;
    if (atEnd && upTo === last) {
      onShownUpTo?.(Number.POSITIVE_INFINITY);
      return;
    }
    onShownUpTo?.(upTo);
  }
  const measureRef = useRef(measure);
  measureRef.current = measure;
  useEffect(() => {
    if (openAt !== undefined && highlighted === openAt) arrived.current = true;
    // The mark going away ends the way to it, when no scroll ended it before.
    measureRef.current();
  }, [highlighted, openAt]);

  return { measure };
}
