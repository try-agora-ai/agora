import { useEffect, useState } from "react";
import { forgetAttempt, type ProviderReturn, providerReturnOf, readAttempt } from "@/lib/connections.ts";
import { ACCOUNTS_PATH, CONNECTIONS_PATH, connectionPath, routeOf, TOOLS_PATH, toolPath } from "@/lib/route.ts";
import { type ToolReturn, toolReturnOf } from "@/lib/tools.ts";

/** Where the provider's return lands: a reconnection on its Connection, anything else on the list. */
function landingOf(providerReturn: ProviderReturn): string {
  if (providerReturn.kind === "reconnected") return connectionPath(providerReturn.connectionId);
  if (providerReturn.kind === "error" && providerReturn.attempt?.connectionId) {
    return connectionPath(providerReturn.attempt.connectionId);
  }
  return CONNECTIONS_PATH;
}

/** #622: a Tool connected or reconnected lands on its page, to set it up; a refusal on the list. */
const toolLandingOf = (toolReturn: ToolReturn): string =>
  toolReturn.kind === "error" ? TOOLS_PATH : toolPath(toolReturn.toolId);

export type ProviderReturnState = {
  /** What the provider's return said, while the person stays on the page it landed on. */
  providerReturn: ProviderReturn | null;
  /** #622: what the return of a Tool's sign-in said, the same way. */
  toolReturn: ToolReturn | null;
  /** The address Work opens at: where the return lands, or the one the page was opened at. */
  landing: string;
  /** The person went elsewhere: what the return said belongs to the page it landed on. */
  dismiss: () => void;
};

/**
 * #247: the provider sends the browser back to Library → Connections with what happened in the query, and a Tool's
 * server to Library → Tools (#622). It is read
 * once, with where the person had gone (`readAttempt`); a reconnection lands on its Connection, reconnected or refused
 * (#255), and the query leaves the address so a reload does not repeat it.
 */
export function useProviderReturn(initialPath: string, initialSearch: string): ProviderReturnState {
  const [opened] = useState(() => {
    const kind = routeOf(initialPath).kind;
    const providerReturn = kind === "connections" ? providerReturnOf(initialSearch, readAttempt()) : null;
    const toolReturn = kind === "tools" || kind === "accounts" ? toolReturnOf(initialSearch) : null;
    // #624: a person's own account comes back to My accounts, and stays there.
    const landing =
      providerReturn !== null
        ? landingOf(providerReturn)
        : toolReturn !== null
          ? kind === "accounts"
            ? ACCOUNTS_PATH
            : toolLandingOf(toolReturn)
          : initialPath;
    return { providerReturn, toolReturn, landing };
  });
  const [providerReturn, setProviderReturn] = useState(opened.providerReturn);
  const [toolReturn, setToolReturn] = useState(opened.toolReturn);

  useEffect(() => {
    if (opened.providerReturn === null && opened.toolReturn === null) return;
    if (opened.providerReturn !== null) forgetAttempt();
    window.history.replaceState(null, "", opened.landing);
  }, [opened]);

  return {
    providerReturn,
    toolReturn,
    landing: opened.landing,
    dismiss: () => {
      setProviderReturn(null);
      setToolReturn(null);
    },
  };
}
