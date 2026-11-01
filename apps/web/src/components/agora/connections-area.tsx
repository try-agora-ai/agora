import type { MeResponse } from "@agora/contracts";
import type { ReactNode } from "react";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import type { ProviderReturn } from "@/lib/connections.ts";
import {
  AGENTS_PATH,
  CONNECTIONS_PATH,
  collectionPath,
  connectionPath,
  FILES_PATH,
  newCollectionFromPath,
  type Route,
} from "@/lib/route.ts";
import { ConnectionList } from "./connection-list.tsx";
import { ConnectionPage } from "./connection-page.tsx";
import { FilesPage } from "./files-page.tsx";
import { LibraryNotFound } from "./library-not-found.tsx";

type Props = {
  route: Route;
  role: NonNullable<MeResponse["workspace"]>["role"];
  /** Who is signed in: who sends the files uploaded on Files (#298). */
  user: MeResponse["user"];
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** Leaves the web for a provider's authorization. */
  navigate: (url: string) => void;
  providerReturn: ProviderReturn | null;
  /** Opens another address of Work. */
  go: (path: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

/**
 * The page of Library → Connections the address names (#257): the list, Files or one Connection; `null` outside
 * Connections, which is how `LibraryArea` knows to look further. Only an Owner manages them: to anyone else every
 * address of Connections reads "Page not found", as a Connection that does not exist (design/240-library-connections, 6).
 */
export function connectionsPageOf({ route, role, user, navigate, providerReturn, go, ...common }: Props): ReactNode {
  const ofConnections = route.kind === "connections" || route.kind === "files" || route.kind === "connection";
  if (ofConnections && role !== "owner") {
    return <LibraryNotFound destination="Agents" onBack={() => go(AGENTS_PATH)} />;
  }
  switch (route.kind) {
    case "connections":
      return (
        <ConnectionList
          {...common}
          navigate={navigate}
          providerReturn={providerReturn}
          onOpenConnection={(id) => go(connectionPath(id))}
          onCreateCollection={(id) => go(newCollectionFromPath(id))}
          onOpenFiles={() => go(FILES_PATH)}
        />
      );
    case "files":
      return <FilesPage {...common} user={user} onBack={() => go(CONNECTIONS_PATH)} />;
    case "connection":
      // The `key` remounts the page when the address names another Connection, so nothing read for it stays.
      return (
        <ConnectionPage
          key={route.connectionId}
          {...common}
          connectionId={route.connectionId}
          navigate={navigate}
          providerReturn={providerReturn}
          onBack={() => go(CONNECTIONS_PATH)}
          onCreateCollection={() => go(newCollectionFromPath(route.connectionId))}
          onOpenCollection={(collectionId) => go(collectionPath(collectionId))}
        />
      );
    default:
      return null;
  }
}
