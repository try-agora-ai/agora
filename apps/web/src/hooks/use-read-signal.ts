import { useCallback, useEffect, useRef } from "react";

/** Event-driven readings share their screen's lifetime and key, including pages requested after the first answer. */
export function useReadSignal(owner: unknown, key?: unknown) {
  const controller = useRef(new AbortController());
  useEffect(() => {
    void owner;
    void key;
    controller.current = new AbortController();
    return () => controller.current.abort();
  }, [owner, key]);
  return useCallback(() => controller.current.signal, []);
}
