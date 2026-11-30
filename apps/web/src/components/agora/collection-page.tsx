import type {
  CollectionAgentsResponse,
  CollectionAudienceImpactResponse,
  CollectionGrantListResponse,
  CollectionResponse,
  CollectionRoomsResponse,
} from "@agora/contracts";
import { Bot, ChevronLeft, Layers, Pencil, Trash2, UserPlus } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  changeCollectionAudience,
  fetchAudienceImpact,
  fetchCollection,
  fetchCollectionAgents,
  fetchCollectionPeople,
  fetchCollectionRooms,
  fetchDataSources,
  fetchGrants,
  fetchMembers,
  grantAccess,
  removeCollection,
  removeCollectionFile,
  revokeAccess,
  setCollectionGrantRole,
} from "@/lib/api.ts";
import { dayOf, itemPath, originOf } from "@/lib/collections.ts";
import { AccessRow } from "./access-row.tsx";
import { CollectionDigests } from "./collection-digests.tsx";
import { collectionItemKey, collectionItemSource } from "./collection-editor-model.ts";
import { CollectionGroups } from "./collection-groups.tsx";
import {
  collectionAccess,
  collectionAudience,
  collectionMaintainers,
  collectionRemovable,
  contentManagement,
  openPresentation,
  revokePresentation,
} from "./collection-presentation.ts";
import { CollectionUpload } from "./collection-upload.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { GiveAccessDialog } from "./give-access-dialog.tsx";
import { LibraryNotFound } from "./library-not-found.tsx";
import { LoadError } from "./load-error.tsx";
import { Notice } from "./notice.tsx";
import { collectionOutcomeOf, RemoveDialog, sourceOutcomeOf } from "./remove-dialog.tsx";
import { RestrictAudienceDialog } from "./restrict-audience-dialog.tsx";
import { RoomsUsedBy, roomCount } from "./rooms-used-by.tsx";
import { itemIcon, SelectedItem } from "./selected-item.tsx";

type Props = {
  client: ApiClient;
  collectionId: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** Back to Library → Collections. */
  onBack: () => void;
  onEdit: () => void;
  onRemoved: () => void;
  /** #429: opens a Room of Used by. */
  onOpenRoom: (roomId: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type PeopleResult = Awaited<ReturnType<typeof fetchMembers>> | Awaited<ReturnType<typeof fetchCollectionPeople>>;

type Grant = CollectionGrantListResponse["grants"][number];

/** ADR-0104: what restricting takes, or why it could not be read; neither while it is read. */
type ImpactState = { value: CollectionAudienceImpactResponse | null; error: string | null };
const NO_IMPACT: ImpactState = { value: null, error: null };

type State =
  | { kind: "loading" }
  | { kind: "not-found" }
  | { kind: "failed"; message: string }
  | { kind: "loaded"; collection: CollectionResponse };

/** Who no longer has a name: they left the workspace after the access was given. */
const nameOf = (person: Grant["person"]) => person.name ?? "Former member";

/**
 * The page of a Collection (#258), as `access.pen` draws it (design/241-library-collections). An Owner sees who has
 * access, in the Access tab, and what it picks, in Content, with Edit, Remove and Give access; a member sees only what
 * it picks. #911: an Owner or maintainer also uploads files to it, in Content. A Collection the person cannot see reads "Page not found", as one that does not exist.
 */
/** #955: a file of the Collection's folder, by the id its item names it with. */
const folderFileOf = (item: CollectionResponse["items"][number]) => ({
  // Stryker disable next-line StringLiteral: a file of the folder is always a node, named by its file's id.
  id: item.nodeId ?? "",
  name: item.title,
});

export function CollectionPage({
  client,
  collectionId,
  failureText,
  onSignedOut,
  onBack,
  onEdit,
  onRemoved,
  onOpenRoom,
  banner,
}: Props) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [sourcesResult, setSourcesResult] = useState<Awaited<ReturnType<typeof fetchDataSources>> | null>(null);
  const [peopleError, setPeopleError] = useState<string | null>(null);
  const [peopleResult, setPeopleResult] = useState<
    Awaited<ReturnType<typeof fetchMembers>> | Awaited<ReturnType<typeof fetchCollectionPeople>> | null
  >(null);
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [grantsError, setGrantsError] = useState<string | null>(null);
  const [giving, setGiving] = useState(false);
  const [revoking, setRevoking] = useState<Grant | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [selectedTab, setSelectedTab] = useState("access");
  const [removing, setRemoving] = useState(false);
  // #955: the file of the Collection's folder whose removal is asked to confirm.
  const [removingFile, setRemovingFile] = useState<{ id: string; name: string } | null>(null);
  const [rooms, setRooms] = useState<(CollectionRoomsResponse & CollectionAgentsResponse) | null>(null);
  // ADR-0104: the change of audience on its way, restricting with its impact or opening.
  const [changingAudience, setChangingAudience] = useState<"restrict" | "open" | null>(null);
  const [impact, setImpact] = useState<ImpactState>(NO_IMPACT);
  const [openBusy, setOpenBusy] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [roomsError, setRoomsError] = useState<string | null>(null);

  /** The message of a failure to show, or `null` when the session ended and the page goes. */
  const messageOf = useCallback(
    (failure: ApiFailure) => {
      if (failure !== "unauthenticated") return failureText(failure);
      onSignedOut();
      return null;
    },
    [failureText, onSignedOut],
  );

  const grantsReading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchGrants(client, collectionId, signal), [client, collectionId]),
    (result) => {
      if (result.ok) {
        setGrants(result.value.grants);
        setGrantsError(null);
      } else setGrantsError(messageOf(result.failure));
    },
    false,
    () => {
      setGrants(null);
      setGrantsError(null);
    },
  );
  const loadGrants = grantsReading.load;

  // #429: Used by, read for whoever sees the Collection; a failure stays in its tab.
  // #758 (ADR-0082): with the agents that know it, a reading of their own read together.
  const roomsReading = useReadRetry(
    useCallback(
      async (signal: AbortSignal) => {
        const [rooms, agents] = await Promise.all([
          fetchCollectionRooms(client, collectionId, signal),
          fetchCollectionAgents(client, collectionId, signal),
        ]);
        if (!rooms.ok) return rooms;
        if (!agents.ok) return agents;
        return { ok: true as const, value: { ...rooms.value, ...agents.value } };
      },
      [client, collectionId],
    ),
    (result) => {
      if (result.ok) {
        setRooms(result.value);
        setRoomsError(null);
      } else setRoomsError(messageOf(result.failure));
    },
  );

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchCollection(client, collectionId, signal), [client, collectionId]),
    (result) => {
      if (result.ok) {
        setState({ kind: "loaded", collection: result.value });
        if (!result.value.canManage) setSelectedTab((current) => (current === "access" ? "content" : current));
        if (!result.value.canManage) return;
        void loadGrants();
      } else if (result.failure === "not_found") setState({ kind: "not-found" });
      else {
        const message = messageOf(result.failure);
        if (message !== null) setState({ kind: "failed", message });
      }
    },
    true,
    () => {
      setState({ kind: "loading" });
    },
  );

  async function give(userId: string, role: "reader" | "maintainer"): Promise<string | null> {
    const result =
      role === "reader"
        ? await grantAccess(client, collectionId, userId)
        : await setCollectionGrantRole(client, collectionId, userId, role);
    if (result.ok) {
      await reading.retry();
      return null;
    }
    return result.failure === "refused" ? result.message : messageOf(result.failure);
  }

  async function changeRole(grant: Grant, role: "reader" | "maintainer") {
    const result = await setCollectionGrantRole(client, collectionId, grant.person.id, role);
    if (result.ok) {
      await reading.retry();
    } else setGrantsError(result.failure === "refused" ? result.message : messageOf(result.failure));
  }

  const impactReading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchAudienceImpact(client, collectionId, signal), [client, collectionId]),
    (result) =>
      setImpact(result.ok ? { value: result.value, error: null } : { value: null, error: messageOf(result.failure) }),
    changingAudience === "restrict",
    () => setImpact(NO_IMPACT),
  );

  async function restrict(keepUserIds: string[], removeUserIds: string[]): Promise<string | null> {
    const result = await changeCollectionAudience(client, collectionId, {
      audience: "restricted",
      keepUserIds,
      removeUserIds,
    });
    // The dialog closes itself once this answers `null`.
    if (result.ok) {
      await reading.retry();
      return null;
    }
    if (result.failure !== "refused") return messageOf(result.failure);
    // Someone the list did not show would lose access: the list is read again before another try.
    if (result.code === "audience_impact_changed") void impactReading.retry();
    return result.message;
  }

  async function openToEveryone() {
    // The dialog shows only the attempt on its way while it is sent, and its answer replaces the last error.
    setOpenBusy(true);
    const result = await changeCollectionAudience(client, collectionId, { audience: "open" });
    setOpenBusy(false);
    if (result.ok) {
      setChangingAudience(null);
      await reading.retry();
      return;
    }
    setOpenError(result.failure === "refused" ? result.message : messageOf(result.failure));
  }

  async function revoke(grant: Grant) {
    setRevokeBusy(true);
    setRevokeError(null);
    const result = await revokeAccess(client, collectionId, grant.person.id);
    setRevokeBusy(false);
    if (result.ok) {
      setRevoking(null);
      await reading.retry();
      return;
    }
    setRevokeError(result.failure === "refused" ? result.message : messageOf(result.failure));
  }

  async function removeFile(file: { id: string; name: string }) {
    const outcome = sourceOutcomeOf(await removeCollectionFile(client, collectionId, file.id), failureText);
    if (outcome === null) onSignedOut();
    else if (outcome.kind === "removed") await reading.retry();
    return outcome ?? { kind: "removed" as const };
  }

  async function remove() {
    const outcome = collectionOutcomeOf(await removeCollection(client, collectionId), failureText);
    if (outcome === null) onSignedOut();
    else if (outcome.kind === "removed") onRemoved();
    return outcome ?? { kind: "removed" as const };
  }

  const back = (
    <Button
      variant="ghost"
      size="sm"
      className="w-fit gap-1 px-1 text-13 text-muted-foreground max-md:ml-6"
      onClick={onBack}
    >
      <ChevronLeft aria-hidden />
      Collections
    </Button>
  );

  const collection = state.kind === "loaded" ? state.collection : null;
  const delegated = collection?.canManageContent === false;
  useReadRetry(
    useCallback((signal: AbortSignal) => fetchDataSources(client, signal), [client, collectionId]),
    (result) => setSourcesResult(result),
    collection?.canManage === true && contentManagement(collection),
    () => setSourcesResult(null),
  );
  const peopleReading = useReadRetry<PeopleResult>(
    useCallback(
      (signal: AbortSignal) =>
        delegated ? fetchCollectionPeople(client, collectionId, signal) : fetchMembers(client, signal),
      [client, collectionId, delegated],
    ),
    (result) => {
      setPeopleResult(result);
      setPeopleError(!result.ok && delegated ? messageOf(result.failure) : null);
    },
    collection?.canManage === true,
    () => {
      setPeopleResult(null);
      setPeopleError(null);
    },
  );
  const dataSources = sourcesResult?.ok ? sourcesResult.value.dataSources : null;
  const members = peopleResult?.ok
    ? "people" in peopleResult.value
      ? peopleResult.value.people
      : peopleResult.value.members
    : null;

  if (state.kind === "not-found") {
    return <LibraryNotFound destination="Collections" onBack={onBack} />;
  }

  if (collection === null)
    return (
      <div className="flex h-svh flex-col gap-5 overflow-y-auto px-7 pt-4 pb-5">
        {back}
        {banner}
        {state.kind === "failed" ? (
          <LoadError message={state.message} pending={reading.pending} onRetry={reading.retry} />
        ) : (
          <Skeleton role="status" aria-label="Loading Collection" className="h-13" />
        )}
      </div>
    );
  const owners = (members ?? []).filter((person) => person.role === "owner");
  // A member made Owner keeps the grant they had; as an Owner they already have access, so the grant is not shown.
  const given = (grants ?? []).filter((grant) => !owners.some((owner) => owner.userId === grant.person.id));
  const emailOf = (userId: string) => members?.find((person) => person.userId === userId)?.email ?? "";
  // #758 (ADR-0082): the agents that know it count in Used by with the Rooms.
  const agentCount = rooms === null ? 0 : rooms.agents.length + rooms.otherAgents;
  const usedBy = rooms === null ? null : (roomCount(rooms) ?? 0) + agentCount;
  const accessError = grantsError ?? peopleError;
  const audienceText = collectionAudience(collection.audience, collection.isCompany);
  const maintainersText = collectionMaintainers(collection.maintainers);
  const access = collectionAccess(collection, owners.length, given.length);
  const content = (
    <ul aria-label="Content" className="flex flex-col rounded-xl border border-border p-1">
      {collection.items.map((item) => (
        <SelectedItem
          key={collectionItemKey(item)}
          icon={itemIcon(item.nodeKind, collectionItemSource(dataSources, item.dataSourceId))}
          name={item.title}
          path={itemPath(item, dataSources)}
          // #955: Owners and maintainers remove a file of the folder here; content of Connections, in the editor.
          onRemove={
            collection.canManage && item.inCollectionFolder === true
              ? () => setRemovingFile(folderFileOf(item))
              : undefined
          }
        />
      ))}
    </ul>
  );

  return (
    <div className="flex h-svh flex-col gap-5 overflow-y-auto px-7 pt-4 pb-5">
      {back}
      {banner}
      <header className="flex flex-wrap items-center gap-4 sm:flex-nowrap">
        <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted">
          <Layers className="size-5 text-muted-foreground" />
        </span>
        <div className="flex min-w-0 flex-1 basis-3/4 flex-col gap-0.5 sm:basis-auto">
          <h1 className="min-w-0 text-lg leading-normal font-semibold wrap-anywhere sm:truncate">{collection.name}</h1>
          <p className="text-13 leading-normal wrap-anywhere text-muted-foreground sm:truncate">
            {originOf(collection.items, dataSources)}
          </p>
        </div>
        {collection.canManage && (
          <>
            <Button variant="outline" onClick={onEdit}>
              <Pencil aria-hidden />
              Edit
            </Button>
            {collectionRemovable(collection) && (
              <Button variant="outline" onClick={() => setRemoving(true)}>
                <Trash2 aria-hidden />
                Remove
              </Button>
            )}
          </>
        )}
      </header>
      {collection.description && (
        <p className="max-w-180 text-sm leading-normal whitespace-pre-wrap text-muted-foreground">
          {collection.description}
        </p>
      )}
      {audienceText && <p className="text-13 text-muted-foreground">{audienceText}</p>}
      {maintainersText && <p className="text-13 text-muted-foreground">{maintainersText}</p>}
      <Tabs value={selectedTab} onValueChange={setSelectedTab} className="gap-5">
        {/* Four tabs outgrow a 320 px screen (#1140): the list wraps instead of scrolling sideways, and each trigger keeps the one-row height. */}
        <TabsList className="max-w-full flex-wrap justify-start group-data-horizontal/tabs:h-auto">
          {collection.canManage && (
            <TabsTrigger className="h-6.5 flex-none text-muted-foreground" value="access">
              {access.label}
            </TabsTrigger>
          )}
          <TabsTrigger
            className="h-6.5 flex-none text-muted-foreground"
            value="content"
          >{`Content · ${collection.items.length}`}</TabsTrigger>
          <TabsTrigger className="h-6.5 flex-none text-muted-foreground" value="used-by">
            {usedBy === null ? "Used by" : `Used by · ${usedBy}`}
          </TabsTrigger>
          <TabsTrigger className="h-6.5 flex-none" value="changes">
            What changed
          </TabsTrigger>
        </TabsList>
        <TabsContent value="changes">
          {selectedTab === "changes" && (
            <CollectionDigests
              key={collectionId}
              client={client}
              collectionId={collectionId}
              onSignedOut={onSignedOut}
              failureText={failureText}
              onOpenRoom={onOpenRoom}
            />
          )}
        </TabsContent>
        {collection.canManage && (
          <TabsContent value="access" className="flex flex-col gap-4">
            <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-4">
              <p className="flex-1 text-sm leading-normal text-muted-foreground">{access.description}</p>
              {collection.audience !== undefined && collection.isCompany !== true && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setOpenError(null);
                    setChangingAudience(collection.audience === "open" ? "restrict" : "open");
                  }}
                >
                  {collection.audience === "open" ? "Restrict access" : "Open to everyone"}
                </Button>
              )}
              <Button onClick={() => setGiving(true)} disabled={members === null || grants === null}>
                <UserPlus aria-hidden />
                Give access
              </Button>
            </div>
            {accessError !== null ? (
              <div className="flex flex-col items-start gap-2">
                <Notice>{accessError}</Notice>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={grantsReading.pending}
                  onClick={() => void Promise.all([grantsReading.retry(), peopleReading.retry()])}
                >
                  Try again
                </Button>
              </div>
            ) : members === null || grants === null ? (
              <Skeleton className="h-16" />
            ) : (
              <>
                <ul
                  aria-label="People with access"
                  className="@container flex flex-col rounded-xl border border-border p-1"
                >
                  {owners.map((owner) => (
                    <AccessRow key={owner.userId} kind="owner" name={owner.name} email={owner.email} />
                  ))}
                  {given.map((grant) => (
                    <AccessRow
                      key={grant.person.id}
                      kind="person"
                      accessRole={grant.role}
                      onRoleChange={(role) => void changeRole(grant, role)}
                      name={nameOf(grant.person)}
                      email={emailOf(grant.person.id)}
                      detail={`Given by ${grant.grantedBy.name ?? "a former member"} on ${dayOf(grant.grantedAt)}`}
                      busy={revokeBusy}
                      onRemove={() => {
                        setRevokeError(null);
                        setRevoking(grant);
                      }}
                    />
                  ))}
                </ul>
                {access.empty && (
                  <p className="text-center text-13 leading-normal text-muted-foreground">{access.empty}</p>
                )}
                {/* #961: the groups once the people are read, so a failure above is the only one the tab shows. */}
                <CollectionGroups
                  client={client}
                  collectionId={collectionId}
                  collectionName={collection.name}
                  messageOf={messageOf}
                />
              </>
            )}
          </TabsContent>
        )}
        <TabsContent value="content" className="flex flex-col gap-4">
          {collection.canManage && (
            <CollectionUpload
              client={client}
              collectionId={collectionId}
              failureText={failureText}
              onSignedOut={onSignedOut}
              onUploaded={reading.retry}
            />
          )}
          {content}
        </TabsContent>
        <TabsContent value="used-by" className="flex flex-col gap-3">
          <RoomsUsedBy
            rooms={rooms}
            error={roomsError}
            pending={roomsReading.pending}
            onRetry={roomsReading.retry}
            label="Rooms with this Collection"
            empty={
              agentCount > 0
                ? null
                : {
                    title: "Not in a Room yet",
                    description: "A Room uses it once an agent that knows it is added there.",
                  }
            }
            onOpenRoom={onOpenRoom}
          />
          {rooms !== null && rooms.agents.length > 0 && (
            <ul aria-label="Agents that know this Collection" className="flex flex-col border-t border-border">
              {rooms.agents.map((agent) => (
                <li key={agent.id} className="flex min-h-14 items-center gap-3 border-b border-border px-4 text-sm">
                  <Bot aria-hidden className="size-4 text-muted-foreground" />
                  <span className="font-medium">{agent.name}</span>
                </li>
              ))}
            </ul>
          )}
          {rooms !== null && rooms.otherAgents > 0 && (
            <p className="text-sm text-muted-foreground">
              {`${rooms.otherAgents} other ${rooms.otherAgents === 1 ? "agent" : "agents"} you can't see`}
            </p>
          )}
        </TabsContent>
      </Tabs>
      {members !== null && grants !== null && (
        <GiveAccessDialog
          open={giving}
          onClose={() => setGiving(false)}
          collectionName={collection.name}
          people={members}
          withAccess={grants.map((grant) => grant.person.id)}
          onGive={give}
        />
      )}
      {revoking !== null && (
        <ConfirmDialog
          open
          onClose={() => setRevoking(null)}
          {...revokePresentation(collection, revoking.person)}
          submittingLabel="Removing…"
          onConfirm={() => void revoke(revoking)}
          submitting={revokeBusy}
          submitError={revokeError}
        />
      )}
      <RestrictAudienceDialog
        open={changingAudience === "restrict"}
        onClose={() => setChangingAudience(null)}
        collectionName={collection.name}
        impact={impact.value}
        impactError={impact.error}
        impactPending={impactReading.pending}
        onRetryImpact={() => void impactReading.retry()}
        onRestrict={restrict}
      />
      {changingAudience === "open" && (
        <ConfirmDialog
          open
          onClose={() => setChangingAudience(null)}
          {...openPresentation(collection.name)}
          submittingLabel="Opening…"
          onConfirm={() => void openToEveryone()}
          submitting={openBusy}
          submitError={openError}
        />
      )}
      {removingFile !== null && (
        <RemoveDialog
          target="file"
          name={removingFile.name}
          onClose={() => setRemovingFile(null)}
          onRemove={() => removeFile(removingFile)}
        />
      )}
      <RemoveDialog
        target="collection"
        name={removing ? collection.name : null}
        onClose={() => setRemoving(false)}
        onRemove={remove}
      />
    </div>
  );
}
