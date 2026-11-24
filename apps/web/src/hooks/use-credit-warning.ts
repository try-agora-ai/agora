import type { CreditWarningResponse } from "@agora/contracts";
import { useEffect, useState } from "react";
import { type ApiClient, fetchCreditWarning } from "@/lib/api.ts";

type Threshold = CreditWarningResponse["threshold"];

/**
 * #1351 (ADR-0160): the share of the cycle's credits the workspace used, read again at each page the person opens, so a
 * band shows without a reload once the share is reached. Only for whoever sees Usage (`reads`); `null` for the rest,
 * and while it is read or when it failed: the band is a notice, never in the way.
 */
export function useCreditWarning(client: ApiClient, reads: boolean, path: string): Threshold {
  const [threshold, setThreshold] = useState<Threshold>(null);
  useEffect(() => {
    if (!reads) return;
    const controller = new AbortController();
    void fetchCreditWarning(client, controller.signal).then((result) => {
      if (!controller.signal.aborted) setThreshold(result.ok ? result.value.threshold : null);
    });
    return () => controller.abort();
  }, [client, reads, path]);
  return reads ? threshold : null;
}
