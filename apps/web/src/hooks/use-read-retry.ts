import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The read callback's identity is its key. Reset drops the previous key's data and error, never on retry.
 * A newer read or an unmount invalidates every older answer.
 */
export function useReadRetry<T>(
  read: (signal: AbortSignal) => Promise<T>,
  receive: (answer: T, current: () => boolean) => void,
  enabled = true,
  reset?: () => void,
) {
  const [pending, setPending] = useState(false);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const receiver = useRef(receive);
  receiver.current = receive;
  const resetter = useRef(reset);
  resetter.current = reset;

  const cancel = useCallback(() => {
    generation.current += 1;
    controller.current?.abort();
    inFlight.current = false;
  }, []);

  const load = useCallback(async () => {
    const asked = ++generation.current;
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    inFlight.current = true;
    setPending(true);
    try {
      const answer = await read(request.signal);
      if (asked === generation.current) receiver.current(answer, () => asked === generation.current);
    } finally {
      if (asked === generation.current) {
        inFlight.current = false;
        setPending(false);
      }
    }
  }, [read]);

  const retry = useCallback(async () => {
    if (!inFlight.current) await load();
  }, [load]);

  useEffect(() => {
    resetter.current?.();
    if (enabled) void load();
    return cancel;
  }, [load, cancel, enabled]);

  return { pending, retry, load };
}
