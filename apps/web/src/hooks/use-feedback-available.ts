import { useEffect, useState } from "react";
import { type ApiClient, fetchFeedbackAvailable } from "@/lib/api.ts";

/** #1232: whether "Send feedback" is offered: only where the API has the team's address, asked once per session. */
export function useFeedbackAvailable(client: ApiClient): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetchFeedbackAvailable(client, controller.signal).then((answer) => {
      if (!controller.signal.aborted) setAvailable(answer);
    });
    return () => controller.abort();
  }, [client]);
  return available;
}
