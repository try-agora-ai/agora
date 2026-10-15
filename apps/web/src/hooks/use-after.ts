import { useEffect, useState } from "react";

/** Whether `ms` have passed since `since` (a `Date.now()` time), turning true by itself when they do. */
export function useAfter(since: number, ms: number): boolean {
  const [passed, setPassed] = useState(() => Date.now() - since >= ms);
  useEffect(() => {
    const left = ms - (Date.now() - since);
    setPassed(left <= 0);
    if (left <= 0) return;
    const timer = setTimeout(() => setPassed(true), left);
    return () => clearTimeout(timer);
  }, [since, ms]);
  return passed;
}
