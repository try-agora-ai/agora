import type { MeResponse } from "@agora/contracts";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import { AGENTS_PATH, type Route, TOOLS_PATH, toolPath } from "@/lib/route.ts";
import type { ToolReturn } from "@/lib/tools.ts";
import { ConnectionNotFound } from "./connection-page.tsx";
import { ToolList } from "./tool-list.tsx";
import { ToolPage } from "./tool-page.tsx";

type Props = {
  route: Route;
  role: NonNullable<MeResponse["workspace"]>["role"];
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** Opens another address of Work. */
  go: (path: string) => void;
  /** #622: leaves the web for the sign-in at a Tool's server. */
  navigate: (url: string) => void;
  /** #622: what the return of a Tool's sign-in said, on the page it landed on. */
  toolReturn: ToolReturn | null;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

/**
 * The page of Library → Tools the address names (#390): the list or one Tool; `null` outside Tools. Only an Owner manages them (P5): to anyone else every address of Tools reads "Page not
 * found", as a Tool that does not exist, and the API is not asked (design/379-tools, Member view · Direct link).
 */
export function toolsPageOf({ route, role, go, toolReturn, ...common }: Props): ReactNode {
  if (route.kind !== "tools" && route.kind !== "tool") return null;
  const toAgents = (
    <Button variant="outline" onClick={() => go(AGENTS_PATH)}>
      Go to Agents
    </Button>
  );
  if (role !== "owner") return <ConnectionNotFound action={toAgents} />;
  if (route.kind === "tools") {
    const refused = toolReturn?.kind === "error" ? toolReturn.code : null;
    return <ToolList {...common} returnError={refused} onOpenTool={(id) => go(toolPath(id))} />;
  }
  const returned = toolReturn !== null && toolReturn.kind !== "error" && toolReturn.toolId === route.toolId;
  // The `key` remounts the page when the address names another Tool, so nothing read for it stays.
  return (
    <ToolPage
      key={route.toolId}
      {...common}
      toolId={route.toolId}
      returned={returned ? toolReturn.kind : null}
      onBack={() => go(TOOLS_PATH)}
      onRemoved={() => go(TOOLS_PATH)}
    />
  );
}
