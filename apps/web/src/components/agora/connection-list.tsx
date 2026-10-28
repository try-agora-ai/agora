import type { LibraryFileListResponse } from "@agora/contracts";
import { Plug, RefreshCw, Upload } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useConnectionSync } from "@/hooks/use-connection-sync.ts";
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
import { ConnectDialog } from "./connect-dialog.tsx";
import { ConnectionRow } from "./connection-row.tsx";
import { Notice } from "./notice.tsx";
import { SyncSelectionDialog } from "./sync-selection-dialog.tsx";

type Props = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onOpenConnection: (connectionId: string) => void;
  onOpenFiles: () => void;
  /** Leaves the web for the provider's authorization. */
  navigate: (url: string) => void;
  /** What the provider's return said, when the page opened from it (#247). */
  providerReturn: ProviderReturn | null;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Files = LibraryFileListResponse;

// What each provider brings, while it is not connected (design/240-library-connections).
const ABOUT = {
  notion: "Pages and databases, read with one account for the whole workspace.",
  google_drive: "Docs, Sheets, Slides and files in folders and shared drives, read-only, with one account.",
  files: "PDF, DOCX, PPTX, TXT, MD and CSV files that Owners upload, up to 50 MB each.",
} as const;

/** A Connection to Notion or Google Drive, with how its sync stands, read again while it syncs. */
function ListedConnection({
  client,
  connection,
  onSignedOut,
  onOpen,
  onReconnect,
  connecting,
}: {
  client: ApiClient;
  connection: Connection;
  onSignedOut: () => void;
  onOpen: () => void;
  onReconnect: () => void;
  /** Back from the provider, until what it syncs is chosen (design: Back from Notion · Connecting). */
  connecting: boolean;
}) {
  const { sync } = useConnectionSync(client, connection.id, onSignedOut);
  const name = PROVIDER_NAMES[connection.kind];
  if (connecting) {
    return (
      <ConnectionRow
        provider={connection.kind}
        name={name}
        meta={`Back from ${connection.kind === "notion" ? "Notion" : "Google"}. Finishing the connection…`}
        status={{ state: "connecting", detail: "Checking the access" }}
        action={
          <Button disabled>
            <Spinner aria-hidden="true" />
            Connecting…
          </Button>
        }
      />
    );
  }
  const now = new Date();
  const finished = sync?.finishedAt ? new Date(sync.finishedAt) : null;
  const status = (() => {
    if (sync === null) return undefined;
    if (sync.connectionState === "needs_reconnecting") {
      const since = sync.needsReconnectingSince;
      return {
        state: "needs-reconnecting" as const,
        // #298: since when, as the design's Needs reconnecting; one marked before that was kept says only the effect.
        detail: since === null ? "Nothing new syncs" : `Since ${dayText(new Date(since), now)} · nothing new syncs`,
      };
    }
    switch (sync.status) {
      case "syncing":
        return { state: "syncing" as const, detail: `${countText(sync.documents)} documents so far` };
      case "synced":
        return {
          state: "synced" as const,
          detail: `${countText(sync.documents)} documents${finished ? ` · ${agoText(finished, now)}` : ""}`,
        };
      case "error":
        return { state: "sync-error" as const, detail: finished ? `Last tried ${momentText(finished, now)}` : "" };
      default:
        return undefined;
    }
  })();
  return (
    <ConnectionRow
      provider={connection.kind}
      name={name}
      meta={connectedByText(connection)}
      status={status}
      action={
        status?.state === "needs-reconnecting" ? (
          <Button onClick={onReconnect}>
            <RefreshCw aria-hidden />
            Reconnect
          </Button>
        ) : (
          <Button variant="outline" onClick={onOpen}>
            Manage
          </Button>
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
  return (
    <ConnectionRow
      provider="files"
      name="Files"
      meta={filesConnectedText(listed) ?? ABOUT.files}
      status={
        files.length === 0
          ? undefined
          : waiting > 0
            ? { state: "syncing", detail: `${count} · ${countText(waiting)} waiting` }
            : { state: "synced", detail: failed > 0 ? `${count} · ${countText(failed)} failed` : count }
      }
      action={
        files.length === 0 ? (
          <Button variant="outline" onClick={onOpen}>
            <Upload aria-hidden />
            Upload files
          </Button>
        ) : (
          <Button variant="outline" onClick={onOpen}>
            Manage
          </Button>
        )
      }
    />
  );
}

/**
 * Library → Connections (#257), as `connections.pen` draws it (design/240-library-connections): one row for each
 * provider, connected or not, and Files. Only an Owner reaches it.
 */
export function ConnectionList({
  client,
  failureText,
  onSignedOut,
  onOpenConnection,
  onOpenFiles,
  navigate,
  providerReturn,
  banner,
}: Props) {
  const [connections, setConnections] = useState<Connection[] | null>(null);
  // What the dialog of Connect or Reconnect is open for.
  const [authorizing, setAuthorizing] = useState<
    { kind: "connect"; provider: Connection["kind"] } | { kind: "reconnect"; connection: Connection } | null
  >(null);
  // Back from the provider with a new Connection, what it syncs is chosen first (design/240-library-connections, 2).
  const [choosing, setChoosing] = useState(providerReturn?.kind === "connected" ? providerReturn.connectionId : null);
  const [files, setFiles] = useState<Files | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    void Promise.all([fetchConnections(client, controller.signal), fetchLibraryFiles(client, controller.signal)]).then(
      ([listed, sent]) => {
        if (!current) return;
        if (!listed.ok || !sent.ok) {
          const failure = !listed.ok ? listed.failure : !sent.ok ? sent.failure : "unexpected";
          if (failure === "unauthenticated") onSignedOut();
          else setLoadError(failureText(failure));
          return;
        }
        setConnections(listed.value.connections);
        setFiles(sent.value);
      },
    );
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, failureText, onSignedOut]);

  const rowsOf = (kind: Connection["kind"]) => {
    const connected = connections?.filter((connection) => connection.kind === kind) ?? [];
    if (connected.length > 0) {
      return connected.map((connection) => (
        <ListedConnection
          key={connection.id}
          client={client}
          connection={connection}
          onSignedOut={onSignedOut}
          onOpen={() => onOpenConnection(connection.id)}
          onReconnect={() => setAuthorizing({ kind: "reconnect", connection })}
          connecting={choosing === connection.id}
        />
      ));
    }
    return (
      <ConnectionRow
        key={kind}
        provider={kind}
        name={PROVIDER_NAMES[kind]}
        meta={ABOUT[kind]}
        action={
          <Button variant="outline" onClick={() => setAuthorizing({ kind: "connect", provider: kind })}>
            <Plug aria-hidden />
            Connect
          </Button>
        }
      />
    );
  };

  const chosenConnection = connections?.find((connection) => connection.id === choosing);
  return (
    <div className="flex h-svh flex-col gap-5 px-7 pt-4 pb-5">
      <header className="flex flex-col gap-1">
        <h1 className="truncate text-lg leading-normal font-semibold">Connections</h1>
        <p className="text-sm leading-normal text-muted-foreground">
          Connect where your team keeps documents and choose what Agora syncs. Collections decide which Rooms can search
          it.
        </p>
      </header>
      {banner}
      {providerReturn?.kind === "error" && (
        <Notice>{returnErrorText(providerReturn.code, providerReturn.attempt, null)}</Notice>
      )}
      {loadError !== null && <p role="alert">{loadError}</p>}
      {connections === null && loadError === null && <Skeleton className="h-18" />}
      {connections !== null && files !== null && (
        <ul aria-label="Connections" className="flex flex-col rounded-lg border border-border p-1">
          {rowsOf("notion")}
          {rowsOf("google_drive")}
          <FilesRow files={files} onOpen={onOpenFiles} />
        </ul>
      )}
      {choosing !== null && chosenConnection && (
        <SyncSelectionDialog
          client={client}
          connection={chosenConnection}
          failureText={failureText}
          onSignedOut={onSignedOut}
          onClose={() => setChoosing(null)}
          onSaved={() => onOpenConnection(chosenConnection.id)}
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
