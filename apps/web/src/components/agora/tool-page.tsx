import type { CollectionListResponse } from "@agora/contracts";
import { ChevronLeft, CircleAlert, KeyRound, LockKeyhole, LogIn, RefreshCw, Trash2, Unplug } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  changeToolAudience,
  classifyToolOperations,
  fetchCollections,
  fetchTool,
  retireTool,
} from "@/lib/api.ts";
import { andList, dayText } from "@/lib/connections.ts";
import { formatDateTime } from "@/lib/date-format.ts";
import {
  audienceEffectText,
  dateText,
  goReconnectTool,
  markOf,
  type Tool,
  tokenNameOf,
  toolConnectedText,
  toolReturnedText,
} from "@/lib/tools.ts";
import { Badge } from "./badge.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { FilterSelect } from "./filter-select.tsx";
import { LibraryNotFound } from "./library-not-found.tsx";
import { LoadError } from "./load-error.tsx";
import { Notice } from "./notice.tsx";
import { isUnclear, OperationRow } from "./operation-row.tsx";
import { ProviderMark } from "./provider-mark.tsx";
import { ReplaceTokenDialog } from "./replace-token-dialog.tsx";
import { ToolAccessLevels } from "./tool-access-levels.tsx";
import { ToolChanges, useToolChanges } from "./tool-changes.tsx";
import { ToolUsedBy, useToolUsers } from "./tool-used-by.tsx";
import { UnapprovedWrites } from "./unapproved-writes.tsx";

type Props = {
  client: ApiClient;
  toolId: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onBack: () => void;
  /** The Tool was retired: the page goes back to the list. */
  onRemoved: () => void;
  /** #622: leaves the web for the sign-in at the Tool's server. */
  navigate: (url: string) => void;
  /** #622: the sign-in that came back here connected or reconnected this Tool. */
  returned: "connected" | "reconnected" | null;
  /** #429: opens an agent of Used by. */
  onOpenAgent: (agentId: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

const WORKSPACE = "workspace";

/** What "Update list" changed (design/379-tools, Linear · List updated): what the server offers now and what it left. */
function listChangeText(name: string, added: string[], removed: string[]): string {
  const offered =
    added.length === 0
      ? `${name} offers no new operations.`
      : added.length === 1
        ? `${name} offers 1 new operation, ${added[0]}. Check the class Agora suggested.`
        : `${name} offers ${added.length} new operations, ${andList(added)}. Check the classes Agora suggested.`;
  if (removed.length === 0) return offered;
  const gone =
    removed.length === 1
      ? `${removed[0]} isn't offered anymore, so agents can't use it.`
      : `${andList(removed)} aren't offered anymore, so agents can't use them.`;
  return `${offered} ${gone}`;
}

/**
 * The page of a Tool (#390), as `page.pen` draws it (design/379-tools, decision 2): who connected it, the address, the
 * token only as saved (never shown), the audience and every operation with its access, "Update list", "Replace token"
 * and "Remove tool". Each change goes to the API at once, and the page shows what it kept.
 */
export function ToolPage({
  client,
  toolId,
  failureText,
  onSignedOut,
  onBack,
  onRemoved,
  navigate,
  returned,
  onOpenAgent,
  banner,
}: Props) {
  const [tool, setTool] = useState<Tool | "not-found" | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [collections, setCollections] = useState<CollectionListResponse["collections"]>([]);
  const [changeError, setChangeError] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [dialog, setDialog] = useState<"replace" | "update" | null>(null);
  // What the last token sent changed in the list: the new operations, marked New, and the notice.
  const [listChange, setListChange] = useState<{ added: string[]; text: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  // #624: reconnecting a personal Tool disconnects everyone's own account, so the Owner confirms it first.
  const [confirmingReconnect, setConfirmingReconnect] = useState(false);
  // #622: why a Reconnect could not leave for the server's sign-in.
  const [reconnectError, setReconnectError] = useState<string | null>(null);
  const [removal, setRemoval] = useState<{ submitting: boolean; error: string | null }>({
    submitting: false,
    error: null,
  });

  const users = useToolUsers(client, toolId, failureText, onSignedOut);
  // #1407: the Changes are read the first time their tab is opened.
  const [changesOpened, setChangesOpened] = useState(false);
  const changes = useToolChanges(client, toolId, changesOpened, failureText, onSignedOut);
  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchTool(client, toolId, signal), [client, toolId]),
    (read) => {
      if (read.ok) {
        setTool(read.value);
      } else if (read.failure === "unauthenticated") onSignedOut();
      else if (read.failure === "refused") setTool("not-found");
      else setLoadError(failureText(read.failure));
    },
    true,
    () => {
      setTool(null);
      setLoadError(null);
    },
  );
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    void fetchCollections(client, controller.signal).then((listed) => {
      if (current && listed.ok) setCollections(listed.value.collections);
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [client]);

  if (tool === "not-found") {
    return <LibraryNotFound destination="Tools" onBack={onBack} />;
  }

  /** Sends one change and shows what the API kept; a refusal stays above the operations until the next change. */
  async function change(request: Promise<Awaited<ReturnType<typeof changeToolAudience>>>) {
    setChanging(true);
    setChangeError(null);
    const result = await request;
    setChanging(false);
    if (result.ok) setTool(result.value);
    else if (result.failure === "unauthenticated") onSignedOut();
    else setChangeError(result.failure === "refused" ? result.message : failureText(result.failure));
  }

  function replaced(next: Tool, before: Tool) {
    const was = new Set(before.operations.map((operation) => operation.name));
    const now = new Set(next.operations.map((operation) => operation.name));
    const added = next.operations.map((operation) => operation.name).filter((name) => !was.has(name));
    const removed = before.operations.map((operation) => operation.name).filter((name) => !now.has(name));
    setListChange(
      dialog === "update" || added.length > 0 || removed.length > 0
        ? { added, text: listChangeText(next.name, added, removed) }
        : null,
    );
    setTool(next);
    setDialog(null);
  }

  /** #622: a Tool connected by sign-in is reconnected, and its list read again, by signing in at its server again. */
  async function reconnect(current: Tool) {
    setReconnectError(await goReconnectTool(client, current, { navigate, onSignedOut, failureText }));
  }

  async function remove(current: Tool) {
    setRemoval({ submitting: true, error: null });
    const result = await retireTool(client, current.id);
    if (result.ok) return onRemoved();
    if (result.failure === "unauthenticated") return onSignedOut();
    setRemoval({
      submitting: false,
      error: result.failure === "refused" ? result.message : failureText(result.failure),
    });
  }

  const back = (
    <Button variant="link" onClick={onBack} className="h-auto self-start p-0 text-13 text-muted-foreground">
      <ChevronLeft aria-hidden />
      Tools
    </Button>
  );
  if (tool === null) {
    return (
      <div className="flex min-h-svh flex-col gap-5 px-7 pt-4 pb-5">
        {back}
        {loadError === null ? (
          <Skeleton className="h-14" />
        ) : (
          <LoadError message={loadError} pending={reading.pending} onRetry={reading.retry} />
        )}
      </div>
    );
  }

  const chosen = tool.audience === null ? WORKSPACE : tool.audience.collectionId;
  const options = [
    { value: WORKSPACE, name: "Workspace" },
    ...collections.map((collection) => ({ value: collection.id, name: collection.name })),
  ];
  // The audience's Collection stays a choice even when the list of Collections did not come.
  if (tool.audience !== null && !options.some((option) => option.value === chosen)) {
    options.push({ value: chosen, name: tool.audience.name });
  }
  const added = new Set(listChange?.added ?? []);
  // The new ones first, then (launch pack) the ones whose effect is unclear, then the rest, each in the server's order.
  const rank = (operation: (typeof tool.operations)[number]) =>
    added.has(operation.name) ? 0 : isUnclear(operation) ? 1 : 2;
  const operations = [...tool.operations].sort((a, b) => rank(a) - rank(b));
  const label = "w-36 shrink-0 text-sm leading-normal text-muted-foreground";
  // #405: the day the server refused the token, unknown for a refusal recorded before it was kept.
  const refusedAt = tool.needsReconnectingSince === null ? null : new Date(tool.needsReconnectingSince);
  const signedIn = tool.authMethod === "oauth";
  const refusedOn = refusedAt ? ` on ${dayText(refusedAt, new Date())}` : "";

  return (
    <div className="flex h-svh flex-col gap-5 overflow-y-auto px-7 pt-4 pb-5">
      {back}
      <header className="flex flex-wrap items-center gap-4 sm:flex-nowrap">
        <ProviderMark provider={markOf(tool.serverUrl)} />
        <div className="flex min-w-0 flex-1 basis-3/4 flex-col gap-0.5 sm:basis-auto">
          <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
            <h1 className="min-w-0 text-lg leading-normal font-semibold wrap-anywhere sm:truncate">{tool.name}</h1>
            {tool.needsReconnecting ? (
              <Badge variant="destructive" icon={Unplug}>
                Needs reconnecting
              </Badge>
            ) : (
              <Badge variant="secondary">Active</Badge>
            )}
          </div>
          <p className="text-13 leading-5 text-muted-foreground max-sm:wrap-anywhere">{toolConnectedText(tool)}</p>
        </div>
        {signedIn ? (
          <Button
            variant={tool.needsReconnecting ? "default" : "outline"}
            onClick={() => (tool.accountMode === "personal" ? setConfirmingReconnect(true) : void reconnect(tool))}
          >
            <LogIn aria-hidden />
            Reconnect
          </Button>
        ) : (
          <Button variant={tool.needsReconnecting ? "default" : "outline"} onClick={() => setDialog("replace")}>
            <KeyRound aria-hidden />
            Replace token
          </Button>
        )}
        <Button variant="outline" onClick={() => setRemoving(true)}>
          <Trash2 aria-hidden />
          Remove tool
        </Button>
      </header>
      {banner}
      {returned !== null && !tool.needsReconnecting && (
        <Notice variant="info">{toolReturnedText(tool, returned)}</Notice>
      )}
      {reconnectError !== null && <Notice>{reconnectError}</Notice>}
      {tool.needsReconnecting && (
        <Notice>
          {signedIn
            ? `${tool.name} refused the shared account's sign-in${refusedOn}. Agents can't use ${tool.name} in any Room until an Owner reconnects it.`
            : `${tool.name} refused the ${tokenNameOf(tool.serverUrl)} of ${tool.account.name}${refusedOn}. Agents can't use ${tool.name} in any Room until an Owner replaces the token.`}
        </Notice>
      )}
      {listChange !== null && <Notice variant="info">{listChange.text}</Notice>}
      <Tabs
        defaultValue="info"
        onValueChange={(value) => {
          if (value === "changes") setChangesOpened(true);
        }}
        className="flex shrink-0 flex-col gap-5 sm:min-h-0 sm:flex-1"
      >
        {/* #1430: four tabs outgrow a 320 px screen, as in the Collection page (#1140): the list wraps instead of
            scrolling sideways, and each trigger keeps the one-row height. */}
        <TabsList
          aria-label="Tool details"
          className="max-w-full flex-wrap justify-start group-data-horizontal/tabs:h-auto group-data-horizontal/tabs:min-h-10"
        >
          <TabsTrigger value="info" className="h-8.5 flex-none px-3 text-muted-foreground">
            Info
          </TabsTrigger>
          <TabsTrigger value="used-by" className="h-8.5 flex-none px-3 text-muted-foreground">
            {users.agents === null ? "Used by" : `Used by · ${users.agents.length}`}
          </TabsTrigger>
          <TabsTrigger value="access" className="h-8.5 flex-none px-3 text-muted-foreground">
            Access
          </TabsTrigger>
          <TabsTrigger value="changes" className="h-8.5 flex-none px-3 text-muted-foreground">
            Changes
          </TabsTrigger>
        </TabsList>
        <TabsContent value="info" className="flex shrink-0 flex-col gap-5 sm:min-h-0 sm:flex-1">
          <dl className="flex shrink-0 flex-col gap-2 rounded-lg border border-border px-5 py-4 max-sm:[&_dt]:w-auto">
            <div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-0">
              <dt className={label}>Address</dt>
              <dd className="min-w-0 text-sm leading-normal wrap-anywhere sm:truncate">{tool.serverUrl}</dd>
            </div>
            <div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-0">
              <dt className={label}>{signedIn ? "Account" : "Token"}</dt>
              <dd
                // A refused token or sign-in reads in the destructive color.
                data-refused={tool.needsReconnecting}
                className="flex min-w-0 items-center gap-6 text-sm leading-normal wrap-anywhere data-[refused=true]:text-destructive"
              >
                {tool.needsReconnecting ? (
                  <>
                    <CircleAlert aria-hidden className="size-4 shrink-0" />
                    {`Refused by ${tool.name}${refusedAt ? ` on ${dateText(refusedAt)}` : ""}`}
                  </>
                ) : (
                  <>
                    <LockKeyhole aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    {signedIn
                      ? tool.accountMode === "personal"
                        ? // #624: how many, never who (ADR-0078).
                          `Personal · ${tool.connectedAccounts} ${tool.connectedAccounts === 1 ? "person" : "people"} connected their own account. Agora renews each one on its own.`
                        : `Shared · signed in on ${dateText(new Date(tool.connectedAt))}. Agora renews the access on its own.`
                      : `Saved on ${dateText(new Date(tool.connectedAt))}. Agora never shows it again.`}
                  </>
                )}
              </dd>
            </div>
            <div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-0">
              <dt className={label}>Audience</dt>
              <dd className="flex w-full min-w-0 flex-col items-start gap-3 sm:w-auto sm:flex-row sm:items-center sm:gap-6 max-sm:[&>button]:w-full">
                <FilterSelect
                  label="Audience"
                  width="w-60"
                  separateFirst
                  disabled={changing}
                  value={chosen}
                  options={options}
                  onChange={(value) =>
                    void change(
                      changeToolAudience(client, tool.id, value === WORKSPACE ? null : { collectionId: value }),
                    )
                  }
                />
                <span className="text-sm leading-normal text-muted-foreground">
                  {audienceEffectText(tool.name, tool.audience)}
                </span>
              </dd>
            </div>
          </dl>
          <section aria-labelledby="tool-operations" className="flex shrink-0 flex-col gap-3 sm:min-h-0 sm:flex-1">
            <div className="flex flex-col items-start gap-3 sm:flex-row sm:gap-6">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <h2 id="tool-operations" className="text-sm leading-normal font-semibold">
                  {`Operations · ${tool.operations.length}`}
                </h2>
                <p className="text-13 leading-5 text-muted-foreground">
                  {`A Write runs without asking for an agent at Read and write, and asks at Ask for approval. A Sensitive one always waits for someone in the Room to approve it, and one turned Off is never offered to agents. Agora suggests each class; correct it here. Agora reads the list once a day, or at once with ${signedIn ? "Reconnect" : "Update list"}, and shows what changed in Changes.`}
                </p>
              </div>
              <span className="shrink-0 self-center text-xs leading-normal text-muted-foreground">
                {listChange === null ? `Updated ${formatDateTime(new Date(tool.connectedAt))}` : "Updated just now"}
              </span>
              {/* #622: a Tool connected by sign-in reads its list again when it is reconnected, in the header. */}
              {!signedIn && (
                <Button variant="outline" onClick={() => setDialog("update")}>
                  <RefreshCw aria-hidden />
                  Update list
                </Button>
              )}
            </div>
            {changeError !== null && (
              <p role="alert" className="text-13 leading-5 text-destructive">
                {changeError}
              </p>
            )}
            <ul
              aria-label="Operations"
              className="flex shrink-0 flex-col rounded-lg border border-border p-1 sm:min-h-0 sm:flex-1 sm:overflow-y-auto max-sm:[&>li]:flex-col max-sm:[&>li]:items-stretch max-sm:[&>li>div]:wrap-anywhere max-sm:[&_[role=radiogroup]]:self-start"
            >
              {operations.map((operation) => (
                <OperationRow
                  key={operation.name}
                  name={operation.name}
                  description={operation.description}
                  access={operation.access}
                  classifiedBy={operation.classifiedBy}
                  readOnlyHint={operation.readOnlyHint}
                  problem={operation.problem}
                  isNew={added.has(operation.name)}
                  unclear={isUnclear(operation)}
                  disabled={changing}
                  onChange={(access) =>
                    void change(classifyToolOperations(client, tool.id, [{ name: operation.name, access }]))
                  }
                />
              ))}
            </ul>
          </section>
        </TabsContent>
        <TabsContent value="used-by">
          <ToolUsedBy users={users} onOpenAgent={onOpenAgent} />
        </TabsContent>
        {/* ADR-0168: each agent's level on the Tool, and the writes that ran without approval. */}
        <TabsContent value="access" className="flex flex-col gap-6">
          <ToolAccessLevels
            client={client}
            by={{ toolId: tool.id }}
            failureText={failureText}
            onSignedOut={onSignedOut}
          />
          <UnapprovedWrites client={client} toolId={tool.id} failureText={failureText} onSignedOut={onSignedOut} />
        </TabsContent>
        <TabsContent value="changes">
          <ToolChanges reading={changes} />
        </TabsContent>
      </Tabs>
      {dialog !== null && (
        <ReplaceTokenDialog
          client={client}
          tool={tool}
          mode={dialog}
          failureText={failureText}
          onSignedOut={onSignedOut}
          onClose={() => setDialog(null)}
          onReplaced={(next) => replaced(next, tool)}
        />
      )}
      <ConfirmDialog
        open={confirmingReconnect}
        onClose={() => setConfirmingReconnect(false)}
        title={`Reconnect ${tool.name}?`}
        description={`Everyone's own account on ${tool.name} is disconnected, and each person connects theirs again in My accounts. Until they do, agents can't act as them in ${tool.name}.`}
        confirmLabel="Reconnect"
        submittingLabel="Opening the sign-in…"
        submittingText={`Opening the sign-in of ${tool.name}…`}
        onConfirm={() => {
          setConfirmingReconnect(false);
          void reconnect(tool);
        }}
        submitting={false}
        submitError={null}
      />
      <ConfirmDialog
        open={removing}
        onClose={() => {
          setRemoving(false);
          setRemoval({ submitting: false, error: null });
        }}
        title={`Remove ${tool.name}?`}
        description={`Agents stop using it in every Room right away, and approvals waiting for it won't run. Its token is deleted, and what agents already did in ${tool.name} stays there. This can't be undone.`}
        confirmLabel="Remove tool"
        submittingLabel="Removing…"
        submittingText={`Removing ${tool.name}…`}
        onConfirm={() => void remove(tool)}
        submitting={removal.submitting}
        submitError={removal.error}
      />
    </div>
  );
}
