import { useCallback, useEffect, useRef, useState } from "react";

/** One read and its recovery action. A newer read or an unmount invalidates every older answer. */
export function useReadRetry<T>(
  read: () => Promise<T>,
  receive: (answer: T, current: () => boolean) => void,
  enabled = true,
) {
  const [pending, setPending] = useState(false);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const receiver = useRef(receive);
  receiver.current = receive;

  const cancel = useCallback(() => {
    generation.current += 1;
    inFlight.current = false;
  }, []);

  const load = useCallback(async () => {
    const asked = ++generation.current;
    inFlight.current = true;
    setPending(true);
    try {
      const answer = await read();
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
    if (enabled) void load();
    return cancel;
  }, [load, cancel, enabled]);

  return { pending, retry, load };
}
