import { useEffect, useState } from "react";
import { forgetAttempt, type ProviderReturn, providerReturnOf, readAttempt } from "@/lib/connections.ts";
import { CONNECTIONS_PATH, connectionPath, routeOf } from "@/lib/route.ts";

/** Where the provider's return lands: a reconnection on its Connection, anything else on the list. */
function landingOf(providerReturn: ProviderReturn): string {
  if (providerReturn.kind === "reconnected") return connectionPath(providerReturn.connectionId);
  if (providerReturn.kind === "error" && providerReturn.attempt?.connectionId) {
    return connectionPath(providerReturn.attempt.connectionId);
  }
  return CONNECTIONS_PATH;
}

export type ProviderReturnState = {
  /** What the provider's return said, while the person stays on the page it landed on. */
  providerReturn: ProviderReturn | null;
  /** The address Work opens at: where the return lands, or the one the page was opened at. */
  landing: string;
  /** The person went elsewhere: what the return said belongs to the page it landed on. */
  dismiss: () => void;
};

/**
 * #247: the provider sends the browser back to Library → Connections with what happened in the query. It is read
 * once, with where the person had gone (`readAttempt`); a reconnection lands on its Connection, reconnected or refused
 * (#255), and the query leaves the address so a reload does not repeat it.
 */
export function useProviderReturn(initialPath: string, initialSearch: string): ProviderReturnState {
  const [opened] = useState(() => {
    const providerReturn =
      routeOf(initialPath).kind === "connections" ? providerReturnOf(initialSearch, readAttempt()) : null;
    return { providerReturn, landing: providerReturn === null ? initialPath : landingOf(providerReturn) };
  });
  const [providerReturn, setProviderReturn] = useState(opened.providerReturn);

  useEffect(() => {
    if (opened.providerReturn === null) return;
    forgetAttempt();
    window.history.replaceState(null, "", opened.landing);
  }, [opened]);

  return { providerReturn, landing: opened.landing, dismiss: () => setProviderReturn(null) };
}
