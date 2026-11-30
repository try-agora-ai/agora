import type { MeResponse } from "@agora/contracts";
import { type ReactNode, useState } from "react";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import type { ProviderReturn } from "@/lib/connections.ts";
import {
  AGENTS_PATH,
  agentPath,
  COLLECTIONS_PATH,
  CONNECTIONS_PATH,
  collectionPath,
  editAgentPath,
  NEW_AGENT_FROM_SCRATCH_PATH,
  NEW_AGENT_PATH,
  ROUTINES_PATH,
  type Route,
  roomPath,
  routinesPath,
} from "@/lib/route.ts";
import type { ToolReturn } from "@/lib/tools.ts";
import { AgentBuilder } from "./agent-builder.tsx";
import { AgentCatalog } from "./agent-catalog.tsx";
import { AgentPage } from "./agent-page.tsx";
import { CollectionEditor } from "./collection-editor.tsx";
import { CollectionList } from "./collection-list.tsx";
import type { NavigationCollection } from "./collection-navigation.tsx";
import { CollectionPage } from "./collection-page.tsx";
import { connectionsPageOf } from "./connections-area.tsx";
import { OwnAccounts } from "./own-accounts.tsx";
import { RoutinesPage } from "./routines-page.tsx";
import { skillsPageOf } from "./skills-area.tsx";
import { toolsPageOf } from "./tools-area.tsx";

type Props = {
  route: Route;
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** Leaves the web for a provider's authorization (#257). */
  navigate: (url: string) => void;
  providerReturn: ProviderReturn | null;
  /** #622: what the return of a Tool's sign-in said. */
  toolReturn: ToolReturn | null;
  /** Opens another address of Work. */
  go: (path: string) => void;
  /** #431: holds a move inside Work while a page has unsaved changes; `null` lets every move through. */
  guardLeave: (guard: ((next: string) => boolean) | null) => void;
  /** #649: opens a Room to try a saved agent in; resolves with what to show when it could not. */
  onTryAgent: (agent: { id: string; name: string }) => Promise<string | null>;
  /** What the list of Collections holds, for the tree of Library, which then has no reading of its own (#425). */
  onCollectionsListed: (collections: NavigationCollection[]) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

/**
 * The page of Library the address names: Agents, Collections, Connections, Tools or Skills. #457: a chunk of its own, which
 * Work loads when the person enters Library.
 */
export function LibraryArea({
  route,
  user,
  workspace,
  navigate,
  providerReturn,
  toolReturn,
  go,
  guardLeave,
  onTryAgent,
  onCollectionsListed,
  ...common
}: Props) {
  // #741: flips at each save of the agent's editor, which remounts the catalog under it so it reads the agents again.
  // Before any save it has no value: only that it changes matters.
  const [fresh, setFresh] = useState<boolean>();
  // The `key`s remount the page and the editor when the address names another Collection, so nothing read for the one
  // before stays on screen.
  switch (route.kind) {
    // #741: the agent's editor opens over the catalog, which stays as it was under it, so closing the editor gives the
    // focus back to what opened it. A save reads the catalog again.
    case "agents":
    case "new-agent":
    case "new-agent-from-scratch":
    case "edit-agent":
      return (
        <>
          <AgentCatalog
            key={String(fresh)}
            {...common}
            onNew={(withMetis) => go(withMetis ? NEW_AGENT_PATH : NEW_AGENT_FROM_SCRATCH_PATH)}
            onOpen={(agent) => go(agentPath(agent.id))}
            onEdit={(agent) => go(editAgentPath(agent.id))}
          />
          {route.kind !== "agents" && (
            <AgentBuilder
              // Another address, another editor: creating an agent moves from New agent to its own editor.
              key={JSON.stringify(route)}
              {...common}
              agentId={route.kind === "edit-agent" ? route.agentId : null}
              withMetis={route.kind === "new-agent"}
              workspaceName={workspace.name}
              go={go}
              guardLeave={guardLeave}
              onTry={onTryAgent}
              onSaved={() => setFresh((now) => !now)}
              // Library → Tools is the Owners' (#390): anyone else would land on Page not found.
              canOpenTools={workspace.role === "owner"}
            />
          )}
        </>
      );
    case "agent":
      return (
        <AgentPage
          key={route.agentId}
          {...common}
          agentId={route.agentId}
          onBack={() => go(AGENTS_PATH)}
          onEdit={() => go(editAgentPath(route.agentId))}
          onOpenRoom={(roomId) => go(roomPath(roomId))}
          onOpenRoutines={() => go(routinesPath(route.agentId))}
        />
      );
    case "routines": {
      // ADR-0123: `?agentId=` from the agent's page narrows the list; the address, not the route, carries it.
      const agentId = new URLSearchParams(window.location.search).get("agentId");
      return (
        <RoutinesPage
          key={agentId ?? ""}
          {...common}
          agentId={agentId}
          onShowAll={() => go(ROUTINES_PATH)}
          onOpenRoom={(roomId) => go(roomPath(roomId))}
        />
      );
    }
    case "collections":
      return (
        <CollectionList
          {...common}
          onOpen={(id) => go(collectionPath(id))}
          onNew={() => go(`${COLLECTIONS_PATH}/new`)}
          onEdit={(id) => go(`${collectionPath(id)}/edit`)}
          onOpenConnections={() => go(CONNECTIONS_PATH)}
          onListed={onCollectionsListed}
        />
      );
    case "new-collection":
      return (
        <CollectionEditor
          {...common}
          collectionId={null}
          fromConnectionId={route.fromConnectionId}
          creatorId={user.id}
          onCancel={() => go(COLLECTIONS_PATH)}
          onSaved={(id) => go(collectionPath(id))}
        />
      );
    case "edit-collection":
      return (
        <CollectionEditor
          key={route.collectionId}
          {...common}
          collectionId={route.collectionId}
          onCancel={() => go(collectionPath(route.collectionId))}
          onSaved={(id) => go(collectionPath(id))}
        />
      );
    case "collection":
      return (
        <CollectionPage
          key={route.collectionId}
          {...common}
          collectionId={route.collectionId}
          onBack={() => go(COLLECTIONS_PATH)}
          onEdit={() => go(`${collectionPath(route.collectionId)}/edit`)}
          onRemoved={() => go(COLLECTIONS_PATH)}
          onOpenRoom={(roomId) => go(roomPath(roomId))}
        />
      );
    case "accounts":
      return <OwnAccounts {...common} navigate={navigate} toolReturn={toolReturn} />;
    default:
      return (
        connectionsPageOf({ ...common, route, role: workspace.role, user, navigate, providerReturn, go }) ??
        toolsPageOf({ ...common, route, role: workspace.role, go, navigate, toolReturn }) ??
        skillsPageOf({ ...common, route, workspace, go })
      );
  }
}
