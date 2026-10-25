import type { MeResponse } from "@agora/contracts";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import { AGENTS_PATH, type Route, TOOLS_PATH, toolPath } from "@/lib/route.ts";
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
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

/**
 * The page of Library → Tools the address names (#390): the list or one Tool; `null` outside Tools, which is how Work
 * knows the area is open. Only an Owner manages them (P5): to anyone else every address of Tools reads "Page not
 * found", as a Tool that does not exist, and the API is not asked (design/379-tools, Member view · Direct link).
 */
export function toolsPageOf({ route, role, go, ...common }: Props): ReactNode {
  if (route.kind !== "tools" && route.kind !== "tool") return null;
  const toAgents = (
    <Button variant="outline" onClick={() => go(AGENTS_PATH)}>
      Go to Agents
    </Button>
  );
  if (role !== "owner") return <ConnectionNotFound action={toAgents} />;
  if (route.kind === "tools") return <ToolList {...common} onOpenTool={(id) => go(toolPath(id))} />;
  // The `key` remounts the page when the address names another Tool, so nothing read for it stays.
  return (
    <ToolPage
      key={route.toolId}
      {...common}
      toolId={route.toolId}
      onBack={() => go(TOOLS_PATH)}
      onRemoved={() => go(TOOLS_PATH)}
    />
  );
}
