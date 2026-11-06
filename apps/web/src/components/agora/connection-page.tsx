import { ChevronLeft, ListChecks, RefreshCw, Trash2 } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useConnectionSync } from "@/hooks/use-connection-sync.ts";
import { useReading } from "@/hooks/use-reading.ts";
import {
  type ApiClient,
  type ApiFailure,
  fetchConnectionRoots,
  fetchConnections,
  removeConnection,
} from "@/lib/api.ts";
import {
  agoText,
  andList,
  type Connection,
  connectedByText,
  countText,
  dayText,
  goAuthorize,
  momentText,
  PROVIDER_NAMES,
  type ProviderReturn,
  returnErrorText,
  rootsText,
  syncErrorText,
} from "@/lib/connections.ts";
import { ConnectDialog } from "./connect-dialog.tsx";
import { ConnectionDocuments } from "./connection-documents.tsx";
import { ConnectionUsedBy, useConnectionUsers } from "./connection-used-by.tsx";
import { LibraryNotFound } from "./library-not-found.tsx";
import { Notice } from "./notice.tsx";
import { ProviderMark } from "./provider-mark.tsx";
import { RemoveDialog, sourceOutcomeOf } from "./remove-dialog.tsx";
import { SyncSelectionDialog } from "./sync-selection-dialog.tsx";
import { SyncSummary } from "./sync-summary.tsx";

type Props = {
  client: ApiClient;
  connectionId: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onBack: () => void;
  /** #739: New collection with what the Connection syncs picked. */
  onCreateCollection: () => void;
  /** Leaves the web for the provider's authorization, to reconnect (#255). */
  navigate: (url: string) => void;
  /** What the provider's return said, when a reconnection of this Connection landed here (#255). */
  providerReturn: ProviderReturn | null;
  /** #429: opens a Collection of Used by. */
  onOpenCollection: (collectionId: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

/**
 * The page of a Connection to Notion or Google Drive (#257), as `status.pen` draws it (design/240-library-connections,
 * decision 3): who connected it, the actions, the notice of its state, the summary with the counts, read again while
 * it syncs, and what it syncs.
 */
export function ConnectionPage({
  client,
  connectionId,
  failureText,
  onSignedOut,
  onBack,
  onCreateCollection,
  navigate,
  providerReturn,
  onOpenCollection,
  banner,
}: Props) {
  const [editing, setEditing] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const { sync, failure, replace } = useConnectionSync(client, connectionId, onSignedOut);
  const users = useConnectionUsers(client, connectionId, failureText, onSignedOut);
  // Who connected it and its account: read again after a reading that failed, as the sync is.
  const readConnections = useCallback((signal: AbortSignal) => fetchConnections(client, signal), [client]);
  const listed = useReading(readConnections, (_, failed) => failed !== null, onSignedOut);
  const connection: Connection | null | "not-found" =
    listed.value === null ? null : (listed.value.connections.find((one) => one.id === connectionId) ?? "not-found");
  const loadError = listed.failure === null ? null : failureText(listed.failure.failure);
  // The names of what it syncs: the roots its account sees, read again after the selection changes. Without them the
  // page says how many it syncs, so a refusal is not followed.
  const readRoots = useCallback(
    (signal: AbortSignal) => fetchConnectionRoots(client, connectionId, signal),
    [client, connectionId],
  );
  const rootsReading = useReading(
    readRoots,
    (_, failed) => failed !== null && failed.failure !== "refused",
    onSignedOut,
  );
  const roots = rootsReading.value?.roots ?? null;

  // #316: removed, the Connection is gone, and the page goes back to the list.
  async function remove() {
    const outcome = sourceOutcomeOf(await removeConnection(client, connectionId), failureText);
    if (outcome === null) onSignedOut();
    else if (outcome.kind === "removed") onBack();
    return outcome ?? { kind: "removed" as const };
  }

  if (connection === "not-found" || failure === "not-found") {
    return <LibraryNotFound destination="Connections" onBack={onBack} />;
  }

  const provider = connection === null ? null : PROVIDER_NAMES[connection.kind];
  const now = new Date();
  const started = sync?.startedAt ? new Date(sync.startedAt) : null;
  const finished = sync?.finishedAt ? new Date(sync.finishedAt) : null;
  const needsReconnecting = sync?.connectionState === "needs_reconnecting";
  const state = needsReconnecting
    ? ("needs-reconnecting" as const)
    : sync?.status === "syncing"
      ? ("syncing" as const)
      : sync?.status === "synced"
        ? ("synced" as const)
        : sync?.status === "error"
          ? ("sync-error" as const)
          : null;
  const line = (() => {
    if (sync === null) return "";
    if (state === "syncing") {
      const when = started ? momentText(started, now) : "just now";
      return `Started ${when}. The counts grow as documents are read.`;
    }
    if (state === "sync-error") return finished ? `Last tried ${momentText(finished, now)}.` : "";
    if (state === null) return "Nothing syncs yet: choose what to sync.";
    return finished ? `Last synced ${agoText(finished, now)}.` : "";
  })();
  const synced = (() => {
    if (sync === null || sync.selection.length === 0) return null;
    const chosen = roots?.filter((root) => sync.selection.includes(root.id)) ?? [];
    // The names come from the roots the account sees; one it no longer sees keeps the count only.
    if (chosen.length !== sync.selection.length) {
      const count = sync.selection.length;
      return `Syncs ${countText(count)} ${count === 1 ? "item" : "items"} with everything under them.`;
    }
    return `Syncs ${rootsText(chosen)} with everything under them: ${andList(chosen.map((root) => root.title))}.`;
  })();
  const returnedError =
    providerReturn?.kind === "error" && providerReturn.attempt?.connectionId === connectionId ? providerReturn : null;

  return (
    <div className="flex min-h-svh flex-col gap-5 px-7 pt-4 pb-5 max-sm:wrap-anywhere">
      <Button
        variant="link"
        onClick={onBack}
        className="h-auto self-start p-0 text-13 text-muted-foreground max-md:ml-6"
      >
        <ChevronLeft aria-hidden />
        Connections
      </Button>
      {connection === null ? (
        loadError === null ? (
          <Skeleton className="h-14" />
        ) : (
          <p role="alert">{loadError}</p>
        )
      ) : (
        <div className="@container">
          <header className="flex flex-wrap items-center gap-4 @min-[720px]:flex-nowrap">
            <ProviderMark provider={connection.kind} size="catalog" />
            <div className="flex min-w-0 flex-1 basis-3/4 flex-col gap-0.5 @min-[720px]:basis-auto">
              <h1 className="min-w-0 text-lg leading-normal font-semibold wrap-anywhere @min-[720px]:truncate">
                {provider}
              </h1>
              <p className="text-13 leading-5 wrap-anywhere text-muted-foreground">{connectedByText(connection)}</p>
            </div>
            <Button variant="outline" onClick={() => setEditing(true)}>
              <ListChecks aria-hidden />
              Edit selection
            </Button>
            {needsReconnecting && (
              <Button onClick={() => setReconnecting(true)}>
                <RefreshCw aria-hidden />
                Reconnect
              </Button>
            )}
            <Button variant="outline" onClick={() => setRemoving(true)}>
              <Trash2 aria-hidden />
              Remove
            </Button>
          </header>
        </div>
      )}
      {banner}
      {connection !== null && returnedError !== null && (
        <Notice>{returnErrorText(returnedError.code, returnedError.attempt, connection, returnedError.refused)}</Notice>
      )}
      {connection !== null && needsReconnecting && returnedError === null && (
        <Notice>{`${provider} stopped accepting the access of ${connection.account.email ?? connection.account.name ?? "the connected account"}${sync?.needsReconnectingSince ? ` on ${dayText(new Date(sync.needsReconnectingSince), now)}` : ""}. What was synced stays searchable, but nothing new syncs until an Owner reconnects.`}</Notice>
      )}
      {connection !== null && !needsReconnecting && sync?.status === "error" && (
        <Notice>{syncErrorText(sync.errorCode, connection.kind)}</Notice>
      )}
      <Tabs defaultValue="info" className="flex flex-col gap-5">
        <TabsList aria-label="Connection details" className="h-10">
          <TabsTrigger value="info" className="px-3 text-muted-foreground">
            Info
          </TabsTrigger>
          <TabsTrigger value="used-by" className="px-3 text-muted-foreground">
            {users.collections === null ? "Used by" : `Used by · ${users.collections.length}`}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="info" className="flex flex-col gap-5">
          {sync === null && failure === "failed" && (
            <p role="alert" className="text-13 leading-5 text-destructive">
              Couldn't read how the sync stands. Agora tries again in a few seconds.
            </p>
          )}
          {sync === null && failure === null && <Skeleton className="h-32" />}
          {sync !== null && (
            <SyncSummary
              state={state}
              line={line}
              documents={sync.documents}
              truncated={sync.truncated}
              skipped={sync.skipped.unsupportedType + sync.skipped.tooLarge}
            />
          )}
          {synced !== null && <p className="text-sm leading-normal">{synced}</p>}
          {sync !== null && (
            <>
              <ConnectionDocuments
                client={client}
                connectionId={connectionId}
                list="cut"
                total={sync.truncated}
                failureText={failureText}
                onSignedOut={onSignedOut}
              />
              <ConnectionDocuments
                client={client}
                connectionId={connectionId}
                list="skipped"
                total={sync.skipped.unsupportedType + sync.skipped.tooLarge}
                failureText={failureText}
                onSignedOut={onSignedOut}
              />
            </>
          )}
        </TabsContent>
        <TabsContent value="used-by">
          <ConnectionUsedBy users={users} onOpenCollection={onOpenCollection} />
        </TabsContent>
      </Tabs>
      {editing && connection !== null && (
        <SyncSelectionDialog
          client={client}
          connection={connection}
          failureText={failureText}
          onSignedOut={onSignedOut}
          onClose={() => setEditing(false)}
          onSaved={(next) => {
            replace(next);
            setEditing(false);
            rootsReading.reread();
          }}
          onCreateCollection={onCreateCollection}
        />
      )}
      <RemoveDialog
        target="connection"
        name={removing && provider !== null ? provider : null}
        onClose={() => setRemoving(false)}
        onRemove={remove}
      />
      <ConnectDialog
        target={reconnecting && connection !== null ? { kind: "reconnect", connection } : null}
        onClose={() => setReconnecting(false)}
        onContinue={() =>
          connection === null
            ? Promise.resolve(null)
            : goAuthorize(
                client,
                { provider: connection.kind, connectionId: connection.id },
                { navigate, onSignedOut, failureText },
              )
        }
      />
    </div>
  );
}
