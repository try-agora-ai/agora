import { useEffect, useRef, useState } from "react";

// How often a reading of Library → Connections is made again while it is followed: a sync or a file on its way, or a
// reading that failed (#257).
const POLL_MS = 5_000;

type Refusal = { ok: false; failure: string };
/** A failed answer other than the session ending, which leaves the page instead. */
type Failed<F extends Refusal> = F & { failure: Exclude<F["failure"], "unauthenticated"> };
const kept = <F extends Refusal>(answer: F): answer is Failed<F> => answer.failure !== "unauthenticated";

export type Reading<T, F extends Refusal> = {
  /** `null` until the first answer. */
  value: T | null;
  /** How the last reading failed; the value on screen, if any, is older. */
  failure: Failed<F> | null;
  /** A change the API took here (a selection saved, a file uploaded), shown at once. */
  change: (update: (shown: T | null) => T) => void;
  /** Reads again now, dropping a reading still on its way. */
  reread: () => void;
};

/**
 * One reading of Library → Connections (#257), with the order of answers every reading of these pages follows:
 * - one reading at a time: the next is asked POLL_MS after the last one answered, never while one is on its way, so a
 *   slow answer is shown instead of being replaced by a newer ask;
 * - each reading carries the generation it was asked in, and a change made here starts a new one: an answer asked
 *   before the change tells the state before it, and is dropped.
 * `follow` says, from what is on screen, whether to read again; `read` must keep its identity between renders.
 */
export function useReading<T, F extends Refusal>(
  read: (signal: AbortSignal) => Promise<{ ok: true; value: T } | F>,
  follow: (value: T | null, failure: Failed<F> | null) => boolean,
  onSignedOut: () => void,
): Reading<T, F> {
  const [value, setValue] = useState<T | null>(null);
  const [failure, setFailure] = useState<Failed<F> | null>(null);
  const [asks, setAsks] = useState(0);
  const [pending, setPending] = useState(true);
  const generation = useRef(0);

  useEffect(() => {
    // `asks` is what asks for this reading again.
    void asks;
    let current = true;
    const controller = new AbortController();
    const asked = generation.current;
    setPending(true);
    void read(controller.signal).then((result) => {
      if (!current) return;
      setPending(false);
      if (asked !== generation.current) return;
      if (result.ok) {
        setValue(result.value);
        setFailure(null);
      } else if (kept(result)) setFailure(result);
      else onSignedOut();
    });
    return () => {
      current = false;
      controller.abort();
    };
  }, [read, onSignedOut, asks]);

  const again = !pending && follow(value, failure);
  useEffect(() => {
    if (!again) return;
    const timer = setTimeout(() => setAsks((count) => count + 1), POLL_MS);
    return () => clearTimeout(timer);
  }, [again]);

  return {
    value,
    failure,
    change: (update) => {
      generation.current += 1;
      setValue(update);
      setFailure(null);
    },
    reread: () => {
      generation.current += 1;
      setAsks((count) => count + 1);
    },
  };
}
