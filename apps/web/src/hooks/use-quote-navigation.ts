import type { RoomEvent } from "@agora/contracts";
import { type RefObject, useEffect, useRef, useState } from "react";

type Options = {
  /** The Room's log as this tab knows it, the requests fetched alone for their quote, and how to reach older ones. */
  log: {
    events: RoomEvent[];
    quoted: ReadonlyMap<number, RoomEvent>;
    fetchQuoted: (seq: number) => Promise<void>;
    loadThrough: (seq: number) => Promise<boolean>;
  };
  conversation: RefObject<HTMLElement | null>;
  /** Cleared on arrival, so the conversation does not jump back to the bottom under the request. */
  stickToBottom: RefObject<boolean>;
};

// How long a request reached from a reply's quote stays marked (#19).
const HIGHLIGHT_MS = 1_500;
// No way to a request under way: a scroll that ends is the person's.
const ARRIVED: () => void = () => undefined;

/**
 * #19: what each reply quotes, and the way from a quote to its request. A request older than the loaded history is
 * fetched alone, so the quote can name it; the click loads the history down to it and marks it for a moment.
 */
export function useQuoteNavigation({ log, conversation, stickToBottom }: Options) {
  const { events, quoted, fetchQuoted, loadThrough } = log;
  const loaded = new Map(events.map((event) => [event.seq, event]));
  const requestAt = (seq: number) => loaded.get(seq) ?? quoted.get(seq);
  const missingRequests = events.flatMap((event) =>
    event.type === "message.posted" && event.payload.replyToSeq !== undefined && !loaded.has(event.payload.replyToSeq)
      ? [event.payload.replyToSeq]
      : [],
  );
  const missingKey = missingRequests.join();
  useEffect(() => {
    for (const seq of missingKey === "" ? [] : missingKey.split(",")) void fetchQuoted(Number(seq));
  }, [missingKey, fetchQuoted]);

  const [highlighted, setHighlighted] = useState<number | null>(null);
  const [goingTo, setGoingTo] = useState<number | null>(null);
  // #468: the lines between are only guessed until they show (index.css), so the smooth scroll can end beside the
  // request; once it ends, the request is put in the middle again at once, now that the lines around it are laid out.
  const settling = useRef(ARRIVED);
  // #1233: a message reached by its link stays marked longer than a quote's request.
  const holdFor = useRef(HIGHLIGHT_MS);
  async function goToRequest(seq: number, holdMs = HIGHLIGHT_MS) {
    if (!(await loadThrough(seq))) return;
    holdFor.current = holdMs;
    setGoingTo(seq);
  }
  // The request is scrolled to once it is on screen, which is a render after the history that holds it arrives.
  useEffect(() => {
    if (goingTo === null) return;
    const target = conversation.current?.querySelector(`[data-seq="${goingTo}"]`);
    if (!target) return;
    stickToBottom.current = false;
    target.scrollIntoView({
      block: "center",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
    settling.current = () => target.scrollIntoView({ block: "center", behavior: "instant" });
    setHighlighted(goingTo);
    setGoingTo(null);
  }, [goingTo, conversation, stickToBottom]);
  useEffect(() => {
    if (highlighted === null) return;
    const timer = setTimeout(() => {
      // A scroll that ends after the mark goes is the person's, not the way to the request.
      settling.current = ARRIVED;
      setHighlighted(null);
    }, holdFor.current);
    return () => clearTimeout(timer);
  }, [highlighted]);
  function arrived() {
    settling.current();
    settling.current = ARRIVED;
  }

  return { requestAt, goToRequest, highlighted, arrived, travelling: () => settling.current !== ARRIVED };
}
