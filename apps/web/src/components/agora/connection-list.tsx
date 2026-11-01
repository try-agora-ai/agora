import type { LibraryFileListResponse } from "@agora/contracts";
import { Plus } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useConnectionSync } from "@/hooks/use-connection-sync.ts";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchConnections, fetchLibraryFiles } from "@/lib/api.ts";
import {
  agoText,
  type Connection,
  connectedByText,
  countText,
  dayText,
  filesConnectedText,
  goAuthorize,
  momentText,
  PROVIDER_NAMES,
  type ProviderReturn,
  returnErrorText,
} from "@/lib/connections.ts";
import { listMemory, useRemembered } from "@/lib/list-memory.ts";
import { ConnectDialog } from "./connect-dialog.tsx";
import { LibraryEmpty } from "./library-empty.tsx";
import { LibraryFilters } from "./library-filters.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { LibraryRow } from "./library-row.tsx";
import { LibraryStatus } from "./library-status.tsx";
import { Notice } from "./notice.tsx";
import { ProviderMark } from "./provider-mark.tsx";
import { type SyncState, syncLabel } from "./sync-badge.tsx";
import { SyncSelectionDialog } from "./sync-selection-dialog.tsx";

type Props = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onOpenConnection: (connectionId: string) => void;
  /** #739: New collection with what the Connection syncs picked. */
  onCreateCollection: (connectionId: string) => void;
  onOpenFiles: () => void;
  /** Leaves the web for the provider's authorization. */
  navigate: (url: string) => void;
  /** What the provider's return said, when the page opened from it (#247). */
  providerReturn: ProviderReturn | null;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Files = LibraryFileListResponse;

/** The filters of the list (#426): Not connected is a Connection that needs reconnecting; Files is always connected. */
const FILTERS = ["All", "Connected", "Not connected"] as const;
type Filter = (typeof FILTERS)[number];

// agora-design-system#8: what the row of Files says before anyone uploads.
const FILES_ABOUT = "Workspace uploads · PDF, DOCX, PPTX, TXT, MD, CSV · 50 MB per file";

const shows = (filter: Filter, connected: boolean) => filter === "All" || (filter === "Connected") === connected;

const matches = (query: string, ...texts: string[]) =>
  texts.join(" ").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

type Status = { state: SyncState; detail: string };

/** The cell of a row with its state and the line under it (#426). */
function StatusCell({ label, attention, detail }: { label: string; attention: boolean; detail?: string }) {
  return (
    <span className="flex max-w-50 shrink-0 flex-col items-end gap-0.5 text-right text-xs leading-5 text-muted-foreground">
      <LibraryStatus tone={attention ? "attention" : "neutral"}>{label}</LibraryStatus>
      {/* #637: the space keeps the state apart from its line in the row's description; a flex column does not lay it out. */}{" "}
      {detail && <span className="line-clamp-2 break-words">{detail}</span>}
    </span>
  );
}

/** How the sync of a Connection stands, as its row says it. */
function statusOf(sync: ReturnType<typeof useConnectionSync>["sync"]): Status | undefined {
  if (sync === null) return undefined;
  const now = new Date();
  const finished = sync.finishedAt ? new Date(sync.finishedAt) : null;
  if (sync.connectionState === "needs_reconnecting") {
    const since = sync.needsReconnectingSince;
    return {
      state: "needs-reconnecting",
      // #298: since when, as the design's Needs reconnecting; one marked before that was kept says only the effect.
      detail: since === null ? "Nothing new syncs" : `Since ${dayText(new Date(since), now)} · nothing new syncs`,
    };
  }
  switch (sync.status) {
    case "syncing":
      return { state: "syncing", detail: `${countText(sync.documents)} documents so far` };
    case "synced":
      return {
        state: "synced",
        detail: `${countText(sync.documents)} documents${finished ? ` · ${agoText(finished, now)}` : ""}`,
      };
    case "error":
      return { state: "sync-error", detail: finished ? `Last tried ${momentText(finished, now)}` : "" };
    default:
      return undefined;
  }
}

/**
 * A Connection to Notion or Google Drive, with how its sync stands, read again while it syncs. It stays mounted while
 * the filter hides it, so its state is still read and counted.
 */
function ListedConnection({
  client,
  connection,
  onSignedOut,
  onOpen,
  connecting,
  onConnected,
  visible,
}: {
  client: ApiClient;
  connection: Connection;
  onSignedOut: () => void;
  onOpen: () => void;
  /** Back from the provider, until what it syncs is chosen (design: Back from Notion · Connecting). */
  connecting: boolean;
  /** Whether it is connected, each time its sync says it again: one that needs reconnecting is not. */
  onConnected: (connected: boolean) => void;
  /** The filter and the search take it in. */
  visible: (connected: boolean, ...texts: string[]) => boolean;
}) {
  const { sync } = useConnectionSync(client, connection.id, onSignedOut);
  const name = PROVIDER_NAMES[connection.kind];
  const status: Status | undefined = connecting
    ? { state: "connecting", detail: "Checking the access" }
    : statusOf(sync);
  const connected = status?.state !== "needs-reconnecting";
  useEffect(() => onConnected(connected), [connected, onConnected]);
  const description = connecting
    ? `Back from ${connection.kind === "notion" ? "Notion" : "Google"}. Finishing the connection…`
    : connectedByText(connection);
  if (!visible(connected, name, description)) return null;
  return (
    <LibraryRow
      title={name}
      description={description}
      icon={<ProviderMark provider={connection.kind} />}
      onOpen={onOpen}
      columns={
        status && (
          <StatusCell
            label={syncLabel(status.state)}
            attention={status.state === "needs-reconnecting" || status.state === "sync-error"}
            detail={status.detail}
          />
        )
      }
    />
  );
}

/** Files, a Connection of the list (design/240-library-connections, decision 2): how many, and how they stand. */
function FilesRow({ files: listed, onOpen }: { files: Files; onOpen: () => void }) {
  const { files } = listed;
  const failed = files.filter((file) => file.status === "failed").length;
  const waiting = files.filter((file) => file.status === "queued").length;
  const count = files.length === 1 ? "1 file" : `${countText(files.length)} files`;
  const detail =
    files.length === 0
      ? undefined
      : waiting > 0
        ? `${count} · ${countText(waiting)} waiting`
        : failed > 0
          ? `${count} · ${countText(failed)} failed`
          : count;
  return (
    <LibraryRow
      title="Files"
      description={filesConnectedText(listed) ?? FILES_ABOUT}
      icon={<ProviderMark provider="files" />}
      onOpen={onOpen}
      columns={<StatusCell label="Workspace Connection" attention={false} detail={detail} />}
    />
  );
}

// #476: the list of Connections as it showed last, at once on the next visit, while it is read again.
const remembered = listMemory<Connection[]>();

/**
 * Library → Connections (#257), as the Library list of agora-design-system#8 draws it (#423, #426): each Connection
 * with how it stands, and Files, filtered by state and searched by name; a row opens the Connection. A provider not
 * connected yet is added, and one that needs reconnecting reconnected, from Add Connection. Only an Owner reaches it.
 */
export function ConnectionList({
  client,
  failureText,
  onSignedOut,
  onOpenConnection,
  onCreateCollection,
  onOpenFiles,
  navigate,
  providerReturn,
  banner,
}: Props) {
  const [connections, setConnections] = useRemembered(remembered);
  // What the dialog of Connect or Reconnect is open for, from Add Connection.
  const [authorizing, setAuthorizing] = useState<
    { kind: "connect"; provider: Connection["kind"] } | { kind: "reconnect"; connection: Connection } | null
  >(null);
  const [filter, setFilter] = useState<Filter>("All");
  const [query, setQuery] = useState("");
  // Back from the provider with a new Connection, what it syncs is chosen first (design/240-library-connections, 2).
  const [choosing, setChoosing] = useState(providerReturn?.kind === "connected" ? providerReturn.connectionId : null);
  const [files, setFiles] = useState<Files | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const reading = useReadRetry(
    useCallback(
      (signal: AbortSignal) => Promise.all([fetchConnections(client, signal), fetchLibraryFiles(client, signal)]),
      [client],
    ),
    ([listed, sent]) => {
      if (!listed.ok || !sent.ok) {
        const failure = !listed.ok ? listed.failure : !sent.ok ? sent.failure : "unexpected";
        if (failure === "unauthenticated") onSignedOut();
        else setLoadError(failureText(failure));
        return;
      }
      setConnections(listed.value.connections);
      setFiles(sent.value);
      setLoadError(null);
    },
  );

  // Whether each Connection is connected, as its row last read it; one not read yet counts as connected.
  const [connectedById, setConnectedById] = useState<Record<string, boolean>>({});
  const markConnected = (id: string, connected: boolean) =>
    setConnectedById((known) => (known[id] === connected ? known : { ...known, [id]: connected }));
  const visible = (connected: boolean, ...texts: string[]) => shows(filter, connected) && matches(query, ...texts);
  const filesShown =
    files !== null && visible(true, "Files", filesConnectedText(files) ?? FILES_ABOUT, "Workspace Connection");
  const shown =
    (connections ?? []).filter((connection) =>
      visible(connectedById[connection.id] ?? true, PROVIDER_NAMES[connection.kind], connectedByText(connection)),
    ).length + Number(filesShown);
  // The provider's Connection, if any: a ready one is not added again; one that needs reconnecting is reconnected.
  const existing = (kind: Connection["kind"]) => connections?.find((connection) => connection.kind === kind);

  const chosenConnection = connections?.find((connection) => connection.id === choosing);
  return (
    <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
      <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
        <LibraryHeading
          title="Connections"
          description="Connect accounts, then choose their content in each Collection."
          action={
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button>
                  <Plus aria-hidden />
                  Add Connection
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                {(["notion", "google_drive"] as const).map((kind) => {
                  const connection = existing(kind);
                  const ready = connection !== undefined && (connectedById[connection.id] ?? true);
                  return (
                    <DropdownMenuItem
                      key={kind}
                      disabled={connections === null || ready}
                      onSelect={() =>
                        setAuthorizing(
                          connection === undefined
                            ? { kind: "connect", provider: kind }
                            : { kind: "reconnect", connection },
                        )
                      }
                    >
                      <ProviderMark provider={kind} size="small" />
                      {PROVIDER_NAMES[kind]}
                      {connection !== undefined && (
                        <span className="ml-auto text-xs text-muted-foreground">
                          {ready ? "Connected" : "Reconnect"}
                        </span>
                      )}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          }
        />
        {banner}
        {providerReturn?.kind === "error" && (
          <Notice>{returnErrorText(providerReturn.code, providerReturn.attempt, null)}</Notice>
        )}
        <LibraryFilters
          values={FILTERS}
          value={filter}
          onChange={setFilter}
          tabLabel="Connection states"
          query={query}
          onQuery={setQuery}
          placeholder="Search Connections…"
          searchLabel="Search Connections"
        />
        {connections === null || files === null || loadError !== null ? (
          <LibraryListContent noun="Connections" error={loadError} pending={reading.pending} onRetry={reading.retry} />
        ) : (
          <div className="flex flex-col">
            <ul aria-label="Connections" className="flex flex-col border-t border-border empty:hidden">
              {connections.map((connection) => (
                <ListedConnection
                  key={connection.id}
                  client={client}
                  connection={connection}
                  onSignedOut={onSignedOut}
                  onOpen={() => onOpenConnection(connection.id)}
                  connecting={choosing === connection.id}
                  onConnected={(connected) => markConnected(connection.id, connected)}
                  visible={visible}
                />
              ))}
              {filesShown && <FilesRow files={files} onOpen={onOpenFiles} />}
            </ul>
            {shown === 0 &&
              (query.trim() !== "" ? (
                <LibraryEmpty title="No matching Connections" description="Try another provider or account name." />
              ) : (
                <LibraryEmpty
                  title="No Connections in this view"
                  description="Choose All to see your configured Connections."
                />
              ))}
            <p role="status" className="mt-4.5 text-right text-xs leading-4.5 text-muted-foreground">
              {shown} {shown === 1 ? "Connection" : "Connections"}
            </p>
          </div>
        )}
      </div>
      {choosing !== null && chosenConnection && (
        <SyncSelectionDialog
          client={client}
          connection={chosenConnection}
          failureText={failureText}
          onSignedOut={onSignedOut}
          onClose={() => setChoosing(null)}
          onSaved={() => onOpenConnection(chosenConnection.id)}
          onCreateCollection={() => onCreateCollection(chosenConnection.id)}
        />
      )}
      <ConnectDialog
        target={authorizing}
        onClose={() => setAuthorizing(null)}
        onContinue={() =>
          authorizing === null
            ? Promise.resolve(null)
            : goAuthorize(
                client,
                authorizing.kind === "connect"
                  ? { provider: authorizing.provider, connectionId: null }
                  : { provider: authorizing.connection.kind, connectionId: authorizing.connection.id },
                { navigate, onSignedOut, failureText },
              )
        }
      />
    </div>
  );
}
